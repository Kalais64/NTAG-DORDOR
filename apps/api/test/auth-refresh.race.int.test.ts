// QA-P005-01 (PLATFORM-005): pencabutan family vs rotasi yang sedang berjalan. Postgres asli, role app + RLS, beberapa
// koneksi paralel nyata. Interleaving dibekukan deterministik dengan kunci baris dari koneksi admin, lalu diulang.
// Lapisan 1 (aplikasi): AuthSessions menserialkan refresh/logout per family. Lapisan 2 (DB, migrasi 0020): trigger
// menjaga invarian "family yang punya baris revoked tidak punya baris lain yang hidup" walau jalur kode lain
// mencabut tanpa kunci aplikasi. Mutan di akhir file membuktikan test lapisan 2 membedakan.
import { createHash } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  PinLoginResponseSchema,
  RefreshResponseSchema,
  RefreshTokenSchema,
} from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { deviceTokenLines } from '../src/seed/device-tokens.js';
import { e1SeedDevices } from '../src/seed/e1.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
/** Pengulangan per skenario balapan (deterministik: setiap putaran memaksa interleaving yang sama). */
const ROUNDS = 10;
const clock = {
  t: new Date('2026-12-08T01:00:00.000Z'),
  now() {
    return this.t;
  },
};

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
const dev: Record<'K1' | 'B1', string> = { K1: '', B1: '' };

const LoginSchema = PinLoginResponseSchema.extend({ refreshToken: RefreshTokenSchema });
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const post = (url: string, auth: string, payload: object) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({ method: 'POST', url, payload, headers: { authorization: auth } });
async function login(device = dev.K1, userId = I.user.Sari): Promise<string> {
  const res = await post('/api/auth/pin', `Device ${device}`, { userId, pin: '111111' });
  expect(res.statusCode).toBe(200);
  return LoginSchema.parse(res.json()).refreshToken;
}
const refresh = (token: string, device = dev.K1) =>
  post('/api/auth/refresh', `Device ${device}`, { refreshToken: token });
const logout = (token: string, device = dev.K1) =>
  post('/api/auth/logout', `Device ${device}`, { refreshToken: token });
async function rotate(token: string): Promise<string> {
  const res = await refresh(token);
  expect(res.statusCode).toBe(200);
  return RefreshResponseSchema.parse(res.json()).refreshToken;
}

async function familyId(token: string): Promise<string> {
  const { rows } = await admin.query<{ family_id: string }>(
    'select family_id from iam.auth_session where refresh_token_hash = $1',
    [sha(token)],
  );
  return rows[0]?.family_id ?? '';
}
/** Status seluruh baris family (urut abjad). */
async function statuses(family: string, tenant: string = I.tenant.A): Promise<string[]> {
  const { rows } = await admin.query<{ status: string }>(
    'select status::text from iam.auth_session where tenant_id = $1 and family_id = $2 order by 1',
    [tenant, family],
  );
  return rows.map((r) => r.status);
}

/** Transaksi admin terbuka yang memegang kunci baris token sampai `release()` (membekukan request di UPDATE-nya). */
async function holdRowLock(token: string): Promise<() => Promise<void>> {
  const c = await h.db.connect('admin');
  await c.query('begin');
  await c.query('select 1 from iam.auth_session where refresh_token_hash = $1 for update', [
    sha(token),
  ]);
  return async () => {
    await c.query('commit');
    await c.end();
  };
}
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

/** Koneksi role app dengan konteks tenant lokal transaksi (setara withTenant), di luar AuthSessions. */
async function appTx(tenant: string): Promise<pg.Client> {
  const c = await h.db.connect('app');
  await c.query('begin');
  await c.query(`select set_config('app.tenant_id', $1, true)`, [tenant]);
  return c;
}
const hash = () => (uuidv7() + uuidv7()).replaceAll('-', '');
const INSERT = `insert into iam.auth_session (id, tenant_id, user_id, device_id, kind, family_id, refresh_token_hash,
                                              expires_at, family_expires_at)
                values ($1, $2, $3, $4, 'pos_pin', $5, $6, now() + interval '1 hour', now() + interval '1 hour')`;
/** Family mentah dengan satu baris active; kembalikan [familyId, sessionId]. */
async function rawFamily(tenant: string, user: string, device: string, family = uuidv7()) {
  const id = uuidv7();
  const c = await appTx(tenant);
  await c.query(INSERT, [id, tenant, user, device, family, hash()]);
  await c.query('commit');
  await c.end();
  return [family, id] as const;
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app')), { clock }), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  admin = await h.db.connect('admin');
  const devices = e1SeedDevices();
  const lines = await deviceTokenLines(app.get(TokenService), devices);
  const byId = new Map(devices.map((d, i) => [d.deviceId, lines[i]?.split('\t')[1] ?? '']));
  dev.K1 = byId.get(I.device.A_SNP_K1) ?? '';
  dev.B1 = byId.get(I.deviceB.B_SNP_K1) ?? '';
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('QA-P005-01 lapisan aplikasi (HTTP, interleaving dipaksa)', () => {
  it(`logout tertahan di belakang rotasi → setelah 204 nol token hidup (${String(ROUNDS)}×)`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const r1 = await login();
      const release = await holdRowLock(r1);
      let rot;
      let out;
      try {
        rot = refresh(r1); // antre pertama: tertahan di UPDATE rotasi
        await waitBlocked(1);
        out = logout(r1); // antre kedua
        await waitBlocked(2);
      } finally {
        await release();
      }
      const [a, b] = await Promise.all([rot, out]);
      expect([a.statusCode, b.statusCode]).toEqual([200, 204]);
      expect(await statuses(await familyId(r1))).toEqual(['revoked', 'revoked']);
      expect((await refresh(RefreshResponseSchema.parse(a.json()).refreshToken)).statusCode).toBe(
        401,
      );
    }
  });

  it(`pakai ulang terdeteksi saat rotasi sah berjalan → token baru ikut dicabut, 1 audit (${String(ROUNDS)}×)`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const s1 = await login();
      const s2 = await rotate(s1);
      await rotate(s1); // tenggang terpakai: pemakaian S1 berikutnya = pakai ulang
      const release = await holdRowLock(s2);
      let rot;
      let reuse;
      try {
        rot = refresh(s2);
        await waitBlocked(1);
        reuse = refresh(s1);
        await waitBlocked(2);
      } finally {
        await release();
      }
      const [a, b] = await Promise.all([rot, reuse]);
      expect([a.statusCode, b.statusCode]).toEqual([200, 401]);
      const fam = await familyId(s1);
      expect(await statuses(fam)).toEqual(['revoked', 'revoked', 'revoked', 'revoked']);
      expect((await refresh(RefreshResponseSchema.parse(a.json()).refreshToken)).statusCode).toBe(
        401,
      );
      const { rows } = await admin.query<{ n: number; revoked: number }>(
        `select count(*)::int as n, max((after->>'revokedSessions')::int) as revoked from platform.audit_log
          where action = 'auth.refresh_reuse' and after->>'familyId' = $1`,
        [fam],
      );
      expect(rows[0]).toEqual({ n: 1, revoked: 4 });
    }
  });

  it(`refresh ×3 + logout paralel tanpa kunci uji → family selalu revoked seluruhnya (${String(ROUNDS * 3)}×)`, async () => {
    for (let i = 0; i < ROUNDS * 3; i++) {
      const r1 = await login();
      const res = await Promise.all([refresh(r1), refresh(r1), logout(r1), refresh(r1)]);
      expect(res[2].statusCode).toBe(204);
      expect(new Set(await statuses(await familyId(r1)))).toEqual(new Set(['revoked']));
      for (const r of res.filter((x) => x.statusCode === 200))
        expect((await refresh(RefreshResponseSchema.parse(r.json()).refreshToken)).statusCode).toBe(
          401,
        );
    }
  });

  it('rotasi sah tunggal tetap bekerja: rantai 5 rotasi → 1 active + 5 rotated, tanpa audit', async () => {
    const r1 = await login();
    let t = r1;
    for (let i = 0; i < 5; i++) t = await rotate(t);
    const fam = await familyId(r1);
    expect(await statuses(fam)).toEqual([
      'active',
      'rotated',
      'rotated',
      'rotated',
      'rotated',
      'rotated',
    ]);
    const { rows } = await admin.query<{ n: number }>(
      `select count(*)::int as n from platform.audit_log where after->>'familyId' = $1`,
      [fam],
    );
    expect(rows[0]?.n).toBe(0);
  });
});

describe('QA-P005-01 lapisan DB (trigger 0020, role app tanpa AuthSessions)', () => {
  it(`UPDATE cabut family tanpa kunci aplikasi vs rotasi belum commit → baris baru ikut revoked (${String(ROUNDS)}×)`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const [fam, s1] = await rawFamily(I.tenant.A, I.user.Sari, I.device.A_SNP_K1);
      const rot = await appTx(I.tenant.A);
      await rot.query(
        `update iam.auth_session set status = 'rotated', rotated_at = now() where id = $1`,
        [s1],
      );
      await rot.query(INSERT, [uuidv7(), I.tenant.A, I.user.Sari, I.device.A_SNP_K1, fam, hash()]);
      const rev = await appTx(I.tenant.A);
      const revoking = rev.query(
        `update iam.auth_session set status = 'revoked', revoked_at = now()
          where family_id = $1 and status <> 'revoked'`,
        [fam],
      );
      await waitBlocked(1);
      await rot.query('commit');
      await revoking;
      await rev.query('commit');
      await Promise.all([rot.end(), rev.end()]);
      expect(await statuses(fam)).toEqual(['revoked', 'revoked']);
    }
  });

  it('INSERT ke family yang sudah revoked → 23514 (rotasi tidak bisa menghidupkan family)', async () => {
    const [fam, s1] = await rawFamily(I.tenant.A, I.user.Sari, I.device.A_SNP_K1);
    const c = await appTx(I.tenant.A);
    await c.query(
      `update iam.auth_session set status = 'revoked', revoked_at = now() where id = $1`,
      [s1],
    );
    await c.query('commit');
    const c2 = await appTx(I.tenant.A);
    expect(
      await sqlState(
        c2.query(INSERT, [uuidv7(), I.tenant.A, I.user.Sari, I.device.A_SNP_K1, fam, hash()]),
      ),
    ).toBe('23514');
    await c2.query('rollback');
    await Promise.all([c.end(), c2.end()]);
    expect(await statuses(fam)).toEqual(['revoked']);
  });

  it('INSERT tertahan selama pencabutan belum commit, lalu ditolak (bukan lolos dengan snapshot lama)', async () => {
    const [fam, s1] = await rawFamily(I.tenant.A, I.user.Sari, I.device.A_SNP_K1);
    const rev = await appTx(I.tenant.A);
    await rev.query(
      `update iam.auth_session set status = 'revoked', revoked_at = now() where id = $1`,
      [s1],
    );
    const ins = await appTx(I.tenant.A);
    const inserting = sqlState(
      ins.query(INSERT, [uuidv7(), I.tenant.A, I.user.Sari, I.device.A_SNP_K1, fam, hash()]),
    );
    await waitBlocked(1);
    await rev.query('commit');
    expect(await inserting).toBe('23514');
    await ins.query('rollback');
    await Promise.all([rev.end(), ins.end()]);
    expect(await statuses(fam)).toEqual(['revoked']);
  });

  it('isolasi tenant: cabut family A tidak menyentuh baris B ber-family_id sama; B tetap bisa terbit', async () => {
    const [fam, a1] = await rawFamily(I.tenant.A, I.user.Sari, I.device.A_SNP_K1);
    await rawFamily(I.tenant.B, I.userB.Dewi, I.deviceB.B_SNP_K1, fam);
    const c = await appTx(I.tenant.A);
    await c.query(
      `update iam.auth_session set status = 'revoked', revoked_at = now() where id = $1`,
      [a1],
    );
    await c.query('commit');
    await c.end();
    expect(await statuses(fam, I.tenant.A)).toEqual(['revoked']);
    expect(await statuses(fam, I.tenant.B)).toEqual(['active']);
    await rawFamily(I.tenant.B, I.userB.Dewi, I.deviceB.B_SNP_K1, fam);
    expect(await statuses(fam, I.tenant.B)).toEqual(['active', 'active']);
    // Konteks A tidak bisa mencabut baris B (RLS), termasuk lewat kaskade.
    const x = await appTx(I.tenant.A);
    const { rowCount } = await x.query(
      `update iam.auth_session set status = 'revoked', revoked_at = now() where tenant_id = $1`,
      [I.tenant.B],
    );
    await x.query('commit');
    await x.end();
    expect(rowCount).toBe(0);
    expect(await statuses(fam, I.tenant.B)).toEqual(['active', 'active']);
  });

  it('app hanya punya EXECUTE fungsi kunci family; role lain tidak', async () => {
    const { rows } = await admin.query<{ r: string; ok: boolean }>(
      `select r, has_function_privilege(r, 'iam.auth_session_family_lock(uuid, uuid)', 'EXECUTE') as ok
         from unnest(array['app', 'sys_relay', 'sys_boss', 'sys_fn']) r order by 1`,
    );
    expect(rows).toEqual([
      { r: 'app', ok: true },
      { r: 'sys_boss', ok: false },
      { r: 'sys_fn', ok: false },
      { r: 'sys_relay', ok: false },
    ]);
  });

  // Terakhir di file: mengubah skema DB test ini (DB terpisah per file) lalu memulihkannya.
  it('mutan: tanpa kaskade + guard INSERT 0011 → balapan yang sama meninggalkan token active (bug QA-P005-01)', async () => {
    const { rows: fnRows } = await admin.query<{ def: string }>(
      `select pg_get_functiondef('iam.auth_session_insert_guard()'::regprocedure) as def`,
    );
    const current = fnRows[0]?.def ?? '';
    await admin.query('drop trigger auth_session_family_revoke on iam.auth_session');
    await admin.query(`create or replace function iam.auth_session_insert_guard() returns trigger
      language plpgsql set search_path = pg_catalog as $$
      begin
        if new.status <> 'active' or new.grace_used or new.rotated_at is not null or new.revoked_at is not null then
          raise exception 'auth_session baru harus active' using errcode = 'check_violation';
        end if;
        return new;
      end $$`);
    try {
      const [fam, s1] = await rawFamily(I.tenant.A, I.user.Sari, I.device.A_SNP_K1);
      const rot = await appTx(I.tenant.A);
      await rot.query(
        `update iam.auth_session set status = 'rotated', rotated_at = now() where id = $1`,
        [s1],
      );
      await rot.query(INSERT, [uuidv7(), I.tenant.A, I.user.Sari, I.device.A_SNP_K1, fam, hash()]);
      const rev = await appTx(I.tenant.A);
      const revoking = rev.query(
        `update iam.auth_session set status = 'revoked', revoked_at = now()
          where family_id = $1 and status <> 'revoked'`,
        [fam],
      );
      await waitBlocked(1);
      await rot.query('commit');
      await revoking;
      await rev.query('commit');
      await Promise.all([rot.end(), rev.end()]);
      expect(await statuses(fam)).toEqual(['active', 'revoked']);
    } finally {
      await admin.query(current);
      await admin.query(`create trigger auth_session_family_revoke after update of status on iam.auth_session
        for each row when (new.status = 'revoked' and old.status <> 'revoked')
        execute function iam.auth_session_family_revoke()`);
    }
  });
});
