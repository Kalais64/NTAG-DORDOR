// CORE_IAM-005 AC1, AC3, AC4 lewat HTTP (Fastify inject), Postgres asli role app + RLS, jam palsu untuk JWT.
import { createHash, createHmac } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiErrorSchema,
  BACKOFFICE_LOGIN_FAILED_MESSAGE,
  BackofficeLoginResponseSchema,
  BackofficeMeResponseSchema,
  BackofficeSessionSchema,
} from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import argon2 from 'argon2';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { appModule } from '../src/app.module.js';
import { AccountAuth } from '../src/platform/account/account-auth.js';
import { TokenService } from '../src/platform/auth/index.js';
import { hashArgon2id } from '../src/platform/crypto/argon2id.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { deviceTokenLines } from '../src/seed/device-tokens.js';
import { e1SeedDevices } from '../src/seed/e1.js';
import { TEST_LOG_KEY, testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const MIN = 60_000;
const clock = {
  t: new Date('2026-12-08T01:00:00.000Z'),
  now() {
    return this.t;
  },
};
const advance = (ms: number) => {
  clock.t = new Date(clock.t.getTime() + ms);
};
const PW = 'Sandi-Rahasia-123';

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;
let deviceK1 = '';

const inject = (method: 'GET' | 'POST', url: string, payload?: object, auth?: string) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({ method, url, payload, headers: auth ? { authorization: auth } : {} });
const login = (email: string, password = PW) =>
  inject('POST', '/api/auth/login', { email, password });
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const code = (res: { statusCode: number; json(): unknown }) => [
  res.statusCode,
  ApiErrorSchema.parse(res.json()).code,
];

async function account(
  email: string,
  members: [tenant: string, user: string][],
  opts: { status?: string; must?: boolean } = {},
): Promise<string> {
  const id = uuidv7();
  await admin.query(
    `insert into platform.account (id, email, password_hash, must_change_password, status)
     values ($1, $2, $3, $4, $5)`,
    [id, email, await hashArgon2id(PW), opts.must ?? false, opts.status ?? 'active'],
  );
  for (const [t, u] of members)
    await admin.query(
      `insert into platform.user_tenant_membership (id, tenant_id, account_id, user_id, status)
       values ($1, $2, $3, $4, 'active')`,
      [uuidv7(), t, id, u],
    );
  return id;
}
async function setSetting(key: string, value: number) {
  await admin.query(`update platform.platform_setting set value = $2::jsonb where key = $1`, [
    key,
    JSON.stringify(value),
  ]);
  advance(2 * MIN); // cache setelan ≤60 dtk
}
async function session(email: string) {
  const res = await login(email);
  expect(res.statusCode).toBe(200);
  const body = BackofficeLoginResponseSchema.parse(res.json());
  if (body.next !== 'session') throw new Error('bukan sesi langsung');
  return body;
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app')), { clock }), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  admin = await h.db.connect('admin');
  tokens = app.get(TokenService);
  const devices = e1SeedDevices();
  const lines = await deviceTokenLines(tokens, devices);
  deviceK1 =
    lines[devices.findIndex((d) => d.deviceId === I.device.A_SNP_K1)]?.split('\t')[1] ?? '';
  await account('rina@kota.id', [[I.tenant.A, I.user.Rina]]);
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('bo-login.success (AC1)', () => {
  it('email dinormalkan → sesi tid=A 15 mnt, audit, hitungan 0; /bo/me tenant A + SNP & KMG + izin', async () => {
    const s = await session(' Rina@Kota.id');
    const claims = await tokens.verifyBackofficeAccess(s.accessToken);
    expect(claims).toMatchObject({ kind: 'backoffice', sub: I.user.Rina, tid: I.tenant.A });
    expect((claims?.exp ?? 0) - (claims?.iat ?? 0)).toBe(900);
    const { rows } = await admin.query(
      `select (select count(*)::int from platform.audit_log where action = 'auth.backoffice_login'
                 and tenant_id = $1 and entity_id = $2) as audits,
              (select failed_login_count from platform.account where email = 'rina@kota.id') as n,
              (select kind::text || ':' || coalesce(device_id::text, '-') from iam.auth_session
                where refresh_token_hash = $3) as row`,
      [I.tenant.A, I.user.Rina, sha(s.refreshToken)],
    );
    expect(rows[0]).toEqual({ audits: 1, n: 0, row: 'backoffice:-' });

    const me = await inject('GET', '/api/bo/me', undefined, `Bearer ${s.accessToken}`);
    expect(me.statusCode).toBe(200);
    const body = BackofficeMeResponseSchema.parse(me.json());
    expect(body.tenant.id).toBe(I.tenant.A);
    expect(body.account.email).toBe('rina@kota.id');
    expect(body.outlets.map((o) => o.id).sort()).toEqual([I.outlet.A_SNP, I.outlet.A_KMG].sort());
    expect(body.outlets.every((o) => o.roleCode === 'owner' && o.permissions.length > 0)).toBe(
      true,
    );
  });
});

describe('bo-login.enumeration (AC1, Adendum 3 butir 8)', () => {
  it('sandi salah / email tak dikenal / disabled / terkunci → 401 body identik, argon2 dipanggil, log HMAC + IP', async () => {
    await account('mati@kota.id', [[I.tenant.A, I.user.Sari]], { status: 'disabled' });
    const lockedId = await account('kunci@kota.id', [[I.tenant.A, I.user.Bima]]);
    await admin.query(
      `update platform.account set login_locked_until = now() + interval '10 minutes' where id = $1`,
      [lockedId],
    );
    const verify = vi.spyOn(argon2, 'verify');
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const lookup = vi.spyOn(AccountAuth.prototype, 'lookup');
    const record = vi.spyOn(AccountAuth.prototype, 'record');
    const cases = [
      ['rina@kota.id', 'salah-total'],
      ['tidakada@kota.id', PW],
      ['mati@kota.id', PW],
      ['kunci@kota.id', PW],
    ] as const;
    const bodies: string[] = [];
    for (const [email, pw] of cases) {
      const res = await login(email, pw);
      expect(res.statusCode).toBe(401);
      bodies.push(res.body);
    }
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0] ?? '{}')).toEqual({
      code: 'LOGIN_FAILED',
      message: BACKOFFICE_LOGIN_FAILED_MESSAGE,
    });
    expect(verify).toHaveBeenCalledTimes(4);
    // Jumlah panggilan DB setara di semua jalur gagal (lookup + record), termasuk tanpa hash.
    expect([lookup.mock.calls.length, record.mock.calls.length]).toEqual([4, 4]);

    const logs = warn.mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.includes('auth.login_failed'));
    expect(logs).toHaveLength(4);
    const parsed = logs.map((l) => JSON.parse(l) as Record<string, string>);
    expect(parsed.map((p) => p.reason)).toEqual(['bad_password', 'unknown', 'disabled', 'locked']);
    for (const [i, [email, pw]] of cases.entries()) {
      expect(parsed[i]?.emailHmac).toBe(
        createHmac('sha256', TEST_LOG_KEY).update(email).digest('hex'),
      );
      expect(parsed[i]?.ip).toBeTruthy();
      expect(logs[i]).not.toContain(email);
      expect(logs[i]).not.toContain(pw);
    }
  });
});

describe('bo-login.must-change / grant (AC3)', () => {
  it('must_change_password → 403 + changeTicket tanpa token; tiket sebagai Bearer /pos/orders & /bo/me → 401', async () => {
    await account('baru@kota.id', [[I.tenant.A, I.user.Joko]], { must: true });
    const res = await login('baru@kota.id');
    expect(code(res)).toEqual([403, 'PASSWORD_CHANGE_REQUIRED']);
    const e = ApiErrorSchema.parse(res.json());
    const ticket = e.code === 'PASSWORD_CHANGE_REQUIRED' ? e.details.changeTicket : '';
    expect(res.body).not.toContain('accessToken');
    expect(code(await inject('POST', '/api/pos/orders', {}, `Bearer ${ticket}`))[0]).toBe(401);
    expect(code(await inject('GET', '/api/bo/me', undefined, `Bearer ${ticket}`))[0]).toBe(401);
    // changeTicket (tanpa tid) bukan tiket pilih brand
    expect(code(await inject('POST', '/api/auth/select-tenant', { loginTicket: ticket }))).toEqual([
      401,
      'UNAUTHENTICATED',
    ]);
  });

  it('tanpa keanggotaan aktif → 403 NO_ACTIVE_MEMBERSHIP', async () => {
    await account('kosong@kota.id', []);
    expect(code(await login('kosong@kota.id'))).toEqual([403, 'NO_ACTIVE_MEMBERSHIP']);
  });
});

describe('bo-login.select-tenant (AC3)', () => {
  const pick = async (email: string) => {
    const res = await login(email);
    const body = BackofficeLoginResponseSchema.parse(res.json());
    if (body.next !== 'select_tenant') throw new Error('bukan pilih brand');
    return new Map(body.tenants.map((t) => [t.tenantId, t.loginTicket]));
  };
  const select = (loginTicket: string | undefined) =>
    inject('POST', '/api/auth/select-tenant', { loginTicket });

  it('anggota A dan B: pilih B → tid=B; tiket (jti sama) dipakai lagi → 401; tenantId di body → 400', async () => {
    const id = await account('dua@kota.id', [
      [I.tenant.A, I.user.Sari],
      [I.tenant.B, I.userB.Andi],
    ]);
    const t = await pick('dua@kota.id');
    expect([...t.keys()].sort()).toEqual([I.tenant.A, I.tenant.B].sort());
    expect(
      code(
        await inject('POST', '/api/auth/select-tenant', {
          loginTicket: t.get(I.tenant.B),
          tenantId: I.tenant.A,
        }),
      ),
    ).toEqual([400, 'VALIDATION']);
    const res = await select(t.get(I.tenant.B));
    expect(res.statusCode).toBe(200);
    const s = BackofficeSessionSchema.parse(res.json());
    expect((await tokens.verifyBackofficeAccess(s.accessToken))?.tid).toBe(I.tenant.B);
    expect(code(await select(t.get(I.tenant.B)))).toEqual([401, 'UNAUTHENTICATED']);
    expect(code(await select(t.get(I.tenant.A)))).toEqual([401, 'UNAUTHENTICATED']);

    // keanggotaan B dicabut sebelum memilih → 403 (tiket tetap terkonsumsi)
    const t2 = await pick('dua@kota.id');
    await admin.query(
      `update platform.user_tenant_membership set status = 'revoked' where account_id = $1 and tenant_id = $2`,
      [id, I.tenant.B],
    );
    expect(code(await select(t2.get(I.tenant.B)))).toEqual([403, 'NOT_A_MEMBER']);
    expect(code(await select(t2.get(I.tenant.A)))).toEqual([401, 'UNAUTHENTICATED']);
    await admin.query(
      `update platform.user_tenant_membership set status = 'active' where account_id = $1`,
      [id],
    );

    // tiket bertanda tangan sah untuk tenant bukan anggota → 403 NOT_A_MEMBER
    const t3 = await pick('dua@kota.id');
    const c = await tokens.verifyLoginTicket(t3.get(I.tenant.A) ?? '');
    const forged = await tokens.signLoginTicket({
      aid: id,
      tokenVersion: 1,
      jti: c?.jti ?? '',
      tid: uuidv7(),
    });
    expect(code(await select(forged))).toEqual([403, 'NOT_A_MEMBER']);

    // > 5 mnt, atau token_version naik → 401
    const t4 = await pick('dua@kota.id');
    advance(5 * MIN + 1000);
    expect(code(await select(t4.get(I.tenant.A)))).toEqual([401, 'UNAUTHENTICATED']);
    const t5 = await pick('dua@kota.id');
    await admin.query(`update platform.account set token_version = 2 where id = $1`, [id]);
    expect(code(await select(t5.get(I.tenant.A)))).toEqual([401, 'UNAUTHENTICATED']);
  });
});

describe('bo-session.refresh / tenant-isolation (AC4)', () => {
  const refresh = (refreshToken: string) => inject('POST', '/api/auth/refresh', { refreshToken });

  it('refresh tanpa Device berotasi; masa diam 1 j → 401; token_version naik → 401 + family revoked', async () => {
    const s = await session('rina@kota.id');
    const r1 = await refresh(s.refreshToken);
    expect(r1.statusCode).toBe(200);
    const s1 = BackofficeSessionSchema.parse(r1.json());
    expect((await tokens.verifyBackofficeAccess(s1.accessToken))?.tid).toBe(I.tenant.A);

    await setSetting('auth.backoffice_refresh_idle_hours', 1);
    const s2 = await session('rina@kota.id');
    advance(60 * MIN + 1000);
    expect(code(await refresh(s2.refreshToken))).toEqual([401, 'UNAUTHENTICATED']);
    await setSetting('auth.backoffice_refresh_idle_hours', 168);

    const s3 = await session('rina@kota.id');
    await admin.query(
      `update platform.account set token_version = token_version + 1 where email = 'rina@kota.id'`,
    );
    expect(code(await refresh(s3.refreshToken))).toEqual([401, 'UNAUTHENTICATED']);
    const { rows } = await admin.query<{ status: string }>(
      `select status::text from iam.auth_session where family_id =
         (select family_id from iam.auth_session where refresh_token_hash = $1)`,
      [sha(s3.refreshToken)],
    );
    expect(rows.map((r) => r.status)).toEqual(['revoked']);
    const logout = await inject('POST', '/api/auth/logout', { refreshToken: s1.refreshToken });
    expect(logout.statusCode).toBe(204);
  });

  it('lintas kind ditolak; withTenant(B) tidak melihat sesi A; trigger/CHECK kolom akun', async () => {
    const s = await session('rina@kota.id');
    const bo = `Bearer ${s.accessToken}`;
    expect(code(await inject('POST', '/api/pos/orders', {}, bo))[0]).toBe(401);
    const pin = await inject(
      'POST',
      '/api/auth/pin',
      { userId: I.user.Sari, pin: '111111' },
      `Device ${deviceK1}`,
    );
    const pinToken = pin.json<{ accessToken: string }>().accessToken;
    expect(code(await inject('GET', '/api/bo/me', undefined, `Bearer ${pinToken}`))[0]).toBe(401);

    const seen = await h.tenantDb.withTenant(forSeed(I.tenant.B), (tx) =>
      tx.execute(
        sql`select count(*)::int as n from iam.auth_session where refresh_token_hash = ${sha(s.refreshToken)}`,
      ),
    );
    expect(seen.rows).toEqual([{ n: 0 }]);

    expect(
      await sqlState(
        h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
          tx.execute(
            sql`update iam.auth_session set account_token_version = 99 where refresh_token_hash = ${sha(s.refreshToken)}`,
          ),
        ),
      ),
    ).toBe('23514');
    expect(
      await sqlState(
        h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
          tx.execute(sql`insert into iam.auth_session (id, tenant_id, user_id, device_id, kind, family_id,
              refresh_token_hash, expires_at, family_expires_at, account_id, account_token_version)
            values (${uuidv7()}, ${I.tenant.A}, ${I.user.Rina}, ${I.device.A_SNP_K1}, 'backoffice', ${uuidv7()},
              ${sha('x')}, now(), now(), ${uuidv7()}, 1)`),
        ),
      ),
    ).toBe('23514');
  });
});
