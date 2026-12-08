// CORE_IAM-005 (QA-P005-01 untuk sesi `backoffice`): refresh/logout backoffice memakai kunci family + baca ulang yang
// sama dengan sesi PIN, dan `token_version` yang naik saat refresh berjalan tetap menolak refresh itu. Postgres asli,
// role app + RLS, koneksi paralel nyata; interleaving dibekukan deterministik dari koneksi admin lalu diulang.
import { createHash } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { BackofficeLoginResponseSchema, BackofficeSessionSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { hashArgon2id } from '../src/platform/crypto/argon2id.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const ROUNDS = 5;
const EMAIL = 'balap@kota.id';
const clock = {
  t: new Date('2026-12-08T01:00:00.000Z'),
  now() {
    return this.t;
  },
};

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let accountId = '';
/** Sandi dibangun saat runtime (tanpa literal berbentuk rahasia di repo). */
const password = `Uji-${uuidv7()}`;

const post = (url: string, payload: object) =>
  app.getHttpAdapter().getInstance().inject({ method: 'POST', url, payload });
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const refresh = (refreshToken: string) => post('/api/auth/refresh', { refreshToken });
const logout = (refreshToken: string) => post('/api/auth/logout', { refreshToken });
const newToken = (res: { json(): unknown }) =>
  BackofficeSessionSchema.parse(res.json()).refreshToken;

async function login(): Promise<string> {
  const res = await post('/api/auth/login', { email: EMAIL, password });
  expect(res.statusCode).toBe(200);
  const body = BackofficeLoginResponseSchema.parse(res.json());
  if (body.next !== 'session') throw new Error('bukan sesi langsung');
  return body.refreshToken;
}
async function familyId(token: string): Promise<string> {
  const { rows } = await admin.query<{ family_id: string }>(
    'select family_id from iam.auth_session where refresh_token_hash = $1',
    [sha(token)],
  );
  return rows[0]?.family_id ?? '';
}
async function statuses(family: string): Promise<string[]> {
  const { rows } = await admin.query<{ status: string }>(
    `select status::text from iam.auth_session where tenant_id = $1 and family_id = $2 and kind = 'backoffice'
      order by 1`,
    [I.tenant.A, family],
  );
  return rows.map((r) => r.status);
}
/** Transaksi admin terbuka yang memegang `sql` (kunci baris / advisory) sampai `release()`. */
async function hold(sql: string, params: unknown[]): Promise<() => Promise<void>> {
  const c = await h.db.connect('admin');
  await c.query('begin');
  await c.query(sql, params);
  return async () => {
    await c.query('commit');
    await c.end();
  };
}
const holdRow = (token: string) =>
  hold('select 1 from iam.auth_session where refresh_token_hash = $1 for update', [sha(token)]);
const holdFamily = (family: string) =>
  hold('select iam.auth_session_family_lock($1::uuid, $2::uuid)', [I.tenant.A, family]);
/** Tunggu sampai ≥n backend `app` database ini menunggu kunci (baris atau advisory). */
async function waitBlocked(n: number): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const { rows } = await admin.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and usename = 'app' and wait_event_type = 'Lock'`,
    );
    if ((rows[0]?.n ?? 0) >= n) return;
    if (Date.now() - t0 > 10_000) throw new Error(`hanya ${String(rows[0]?.n)} request tertahan`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app')), { clock }), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  admin = await h.db.connect('admin');
  accountId = uuidv7();
  await admin.query(`insert into platform.account (id, email, password_hash) values ($1, $2, $3)`, [
    accountId,
    EMAIL,
    await hashArgon2id(password),
  ]);
  await admin.query(
    `insert into platform.user_tenant_membership (id, tenant_id, account_id, user_id, status)
     values ($1, $2, $3, $4, 'active')`,
    [uuidv7(), I.tenant.A, accountId, I.user.Rina],
  );
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('bo-session.race refresh vs logout (kunci family + baca ulang)', () => {
  it(`logout tertahan di belakang rotasi → 200 lalu 204, nol token hidup (${String(ROUNDS)}×)`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const r1 = await login();
      const release = await holdRow(r1);
      let rot;
      let out;
      try {
        rot = refresh(r1); // tertahan di UPDATE rotasi (sudah memegang kunci family)
        await waitBlocked(1);
        out = logout(r1); // tertahan di kunci family
        await waitBlocked(2);
      } finally {
        await release();
      }
      const [a, b] = await Promise.all([rot, out]);
      expect([a.statusCode, b.statusCode]).toEqual([200, 204]);
      expect(await statuses(await familyId(r1))).toEqual(['revoked', 'revoked']);
      expect((await refresh(newToken(a))).statusCode).toBe(401);
    }
  });

  it(`refresh tertahan di belakang logout → 401, family revoked tanpa baris baru (${String(ROUNDS)}×)`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const r1 = await login();
      const release = await holdRow(r1);
      let out;
      let rot;
      try {
        out = logout(r1); // tertahan di UPDATE cabut (sudah memegang kunci family)
        await waitBlocked(1);
        rot = refresh(r1); // tertahan di kunci family, lalu membaca ulang status revoked
        await waitBlocked(2);
      } finally {
        await release();
      }
      const [b, a] = await Promise.all([out, rot]);
      expect([a.statusCode, b.statusCode]).toEqual([401, 204]);
      expect(await statuses(await familyId(r1))).toEqual(['revoked']);
    }
  });

  it(`refresh ×3 + logout paralel tanpa kunci uji → family selalu revoked seluruhnya (${String(ROUNDS * 2)}×)`, async () => {
    for (let i = 0; i < ROUNDS * 2; i++) {
      const r1 = await login();
      const res = await Promise.all([refresh(r1), refresh(r1), logout(r1), refresh(r1)]);
      expect(res[2].statusCode).toBe(204);
      expect(new Set(await statuses(await familyId(r1)))).toEqual(new Set(['revoked']));
      for (const r of res.filter((x) => x.statusCode === 200))
        expect((await refresh(newToken(r))).statusCode).toBe(401);
    }
  });
});

describe('bo-session.race token_version naik saat refresh berjalan', () => {
  it(`refresh tertahan di kunci family, token_version naik lalu kunci lepas → 401 + family revoked + 1 audit (${String(ROUNDS)}×)`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const r1 = await login();
      const fam = await familyId(r1);
      const release = await holdFamily(fam);
      let rot;
      try {
        rot = refresh(r1); // status akun sudah dibaca (versi lama), tertahan di kunci family
        await waitBlocked(1);
        await admin.query(
          'update platform.account set token_version = token_version + 1 where id = $1',
          [accountId],
        );
      } finally {
        await release();
      }
      const a = await rot;
      expect(a.statusCode).toBe(401);
      expect(new Set(await statuses(fam))).toEqual(new Set(['revoked']));
      const { rows } = await admin.query<{ n: number; reason: string }>(
        `select count(*)::int as n, max(after->>'reason') as reason from platform.audit_log
          where action = 'auth.session_revoked' and after->>'familyId' = $1`,
        [fam],
      );
      expect(rows[0]).toEqual({ n: 1, reason: 'account_changed' });
    }
  });

  it('kontrol: tanpa perubahan akun refresh tertahan yang sama tetap 200 dan token baru hidup', async () => {
    const r1 = await login();
    const fam = await familyId(r1);
    const release = await holdFamily(fam);
    let rot;
    try {
      rot = refresh(r1);
      await waitBlocked(1);
    } finally {
      await release();
    }
    const a = await rot;
    expect(a.statusCode).toBe(200);
    expect(await statuses(fam)).toEqual(['active', 'rotated']);
    expect((await refresh(newToken(a))).statusCode).toBe(200);
  });
});
