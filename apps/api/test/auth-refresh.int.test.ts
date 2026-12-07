// PLATFORM-005 AC1–AC4 (+AC2b, AC2c): refresh token berotasi lewat HTTP (Fastify inject), Postgres asli role app + RLS,
// jam palsu. AC5 (FE, e2e) di apps/staff.
import { createHash, randomBytes } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiErrorSchema,
  PinLoginResponseSchema,
  RefreshResponseSchema,
  RefreshTokenSchema,
  TimestampSchema,
} from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { createApp } from '../src/platform/http/create-app.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { deviceTokenLines } from '../src/seed/device-tokens.js';
import { e1SeedDevices } from '../src/seed/e1.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const clock = {
  t: new Date('2026-12-04T01:00:00.000Z'),
  now() {
    return this.t;
  },
};
const advance = (ms: number) => {
  clock.t = new Date(clock.t.getTime() + ms);
};

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
const dev: Record<'K1' | 'K2' | 'B1', string> = { K1: '', K2: '', B1: '' };

/** Server selalu mengirim refresh token saat login (opsional di kontrak hanya selama transisi FE). */
const LoginSchema = PinLoginResponseSchema.extend({
  refreshToken: RefreshTokenSchema,
  refreshExpiresAt: TimestampSchema,
});
const GENERIC_401 = [401, 'UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa'];
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const post = (url: string, auth: string, payload: object) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: 'POST',
      url,
      payload,
      headers: { authorization: auth },
    });
const rejected = (res: { statusCode: number; json(): unknown }) => {
  const e = ApiErrorSchema.parse(res.json());
  return [res.statusCode, e.code, e.message];
};
async function login(device: string, userId = I.user.Sari, pin = '111111') {
  const res = await post('/api/auth/pin', `Device ${device}`, { userId, pin });
  expect(res.statusCode).toBe(200);
  return LoginSchema.parse(res.json());
}
const refresh = (token: string, device = dev.K1) =>
  post('/api/auth/refresh', `Device ${device}`, { refreshToken: token });
async function rotate(token: string, device = dev.K1) {
  const res = await refresh(token, device);
  expect(res.statusCode).toBe(200);
  return RefreshResponseSchema.parse(res.json());
}
const logout = (token: string, device = dev.K1) =>
  post('/api/auth/logout', `Device ${device}`, { refreshToken: token });

interface Row {
  status: string;
  grace_used: boolean;
  family_id: string;
  expires_at: Date;
  family_expires_at: Date;
}
async function rowOf(token: string): Promise<Row | undefined> {
  const { rows } = await admin.query<Row>(
    `select status, grace_used, family_id, expires_at, family_expires_at from iam.auth_session
      where refresh_token_hash = $1`,
    [sha(token)],
  );
  return rows[0];
}
/** Status semua baris family token ini, urut abjad (urutan terbit tidak dijamin dalam satu milidetik). */
async function family(token: string): Promise<string[]> {
  const { rows } = await admin.query<{ status: string }>(
    `select status::text from iam.auth_session where family_id = $1 order by 1`,
    [(await rowOf(token))?.family_id],
  );
  return rows.map((r) => r.status);
}
async function audits(action: string, token: string): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    `select count(*)::int as n from platform.audit_log where action = $1 and after->>'familyId' = $2`,
    [action, (await rowOf(token))?.family_id],
  );
  return rows[0]?.n ?? -1;
}
async function setSetting(key: string, value: number) {
  await admin.query(`update platform.platform_setting set value = $2::jsonb where key = $1`, [
    key,
    JSON.stringify(value),
  ]);
  advance(2 * MIN); // cache setelan ≤60 dtk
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
  dev.K2 = byId.get(I.device.A_SNP_K2) ?? '';
  dev.B1 = byId.get(I.deviceB.B_SNP_K1) ?? '';
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('AC1 refresh.rotate', () => {
  it('login → refresh token opaque; refresh → access token baru + token baru, lama rotated, DB hanya hash', async () => {
    const t0 = clock.t.getTime();
    const s = await login(dev.K1);
    expect(s.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.refreshExpiresAt).toBe(new Date(t0 + 4 * HOUR).toISOString());
    advance(14 * MIN);
    const res = await refresh(s.refreshToken);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const r = RefreshResponseSchema.parse(res.json());
    expect(r.refreshToken).not.toBe(s.refreshToken);
    expect(r.refreshExpiresAt).toBe(new Date(clock.t.getTime() + 4 * HOUR).toISOString());
    const claims = (await app.get(TokenService).verifyAccess(r.accessToken)) ?? {};
    expect(claims).toMatchObject({
      kind: 'pos_pin',
      sub: I.user.Sari,
      tid: I.tenant.A,
      oid: I.outlet.A_SNP,
      did: I.device.A_SNP_K1,
      ver: 1,
      iat: clock.t.getTime() / SEC,
      exp: clock.t.getTime() / SEC + 900,
    });
    expect(await family(s.refreshToken)).toEqual(['active', 'rotated']);
    expect((await rowOf(r.refreshToken))?.family_id).toBe((await rowOf(s.refreshToken))?.family_id);
    const { rows } = await admin.query<{ n: number }>(
      `select count(*)::int as n from iam.auth_session where refresh_token_hash in ($1, $2)
          or position($1 in refresh_token_hash) > 0 or position($2 in refresh_token_hash) > 0`,
      [s.refreshToken, r.refreshToken],
    );
    expect(rows[0]?.n).toBe(0);
    // Access token hasil refresh dipakai di endpoint Bearer.
    const staff = await app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: 'GET',
        url: '/api/pos/staff',
        headers: { authorization: `Bearer ${r.accessToken}` },
      });
    expect(staff.statusCode).toBe(200);
  });

  it('body tidak sah → 400; skema Bearer → 401 (refresh wajib token perangkat)', async () => {
    const s = await login(dev.K1);
    expect((await post('/api/auth/refresh', `Device ${dev.K1}`, {})).statusCode).toBe(400);
    expect((await refresh(`${s.refreshToken}x`)).statusCode).toBe(400);
    const bearer = await post('/api/auth/refresh', `Bearer ${s.accessToken}`, {
      refreshToken: s.refreshToken,
    });
    expect(bearer.statusCode).toBe(401);
    expect(await family(s.refreshToken)).toEqual(['active']);
  });
});

describe('AC2 refresh.reuse-detection + refresh.concurrency', () => {
  it('R1 dipakai lagi 10 dtk setelah rotasi → 200 token saudara, grace_used', async () => {
    const r1 = (await login(dev.K1)).refreshToken;
    const r2 = (await rotate(r1)).refreshToken;
    advance(10 * SEC);
    const r3 = (await rotate(r1)).refreshToken;
    expect((await rowOf(r1))?.grace_used).toBe(true);
    expect([(await rowOf(r2))?.status, (await rowOf(r3))?.status]).toEqual(['active', 'active']);
    expect(await audits('auth.refresh_reuse', r1)).toBe(0);
  });

  it('S1 dipakai 31 dtk setelah rotasi → 401, seluruh family revoked, S2 ikut ditolak, 1 audit', async () => {
    const s1 = (await login(dev.K1)).refreshToken;
    const s2 = (await rotate(s1)).refreshToken;
    advance(31 * SEC);
    expect(rejected(await refresh(s1))).toEqual(GENERIC_401);
    expect(await family(s1)).toEqual(['revoked', 'revoked']);
    expect(rejected(await refresh(s2))).toEqual(GENERIC_401);
    expect(await audits('auth.refresh_reuse', s1)).toBe(1);
    const { rows } = await admin.query<Record<string, unknown>>(
      `select actor_user_id, actor_device_id, outlet_id, entity_type, entity_id, result, after
         from platform.audit_log where action = 'auth.refresh_reuse' and after->>'familyId' = $1`,
      [(await rowOf(s1))?.family_id],
    );
    expect(rows[0]).toMatchObject({
      actor_user_id: null,
      actor_device_id: I.device.A_SNP_K1,
      outlet_id: I.outlet.A_SNP,
      entity_type: 'iam.user',
      entity_id: I.user.Sari,
      result: 'rejected',
      after: { revokedSessions: 2 },
    });
    expect(JSON.stringify(rows[0])).not.toContain(s1);
  });

  it('dua refresh paralel dengan R2 → tepat satu rotasi, yang lain lewat tenggang (keduanya 200)', async () => {
    const r1 = (await login(dev.K1)).refreshToken;
    const r2 = (await rotate(r1)).refreshToken;
    const out = await Promise.all([refresh(r2), refresh(r2)]);
    expect(out.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await rowOf(r2)).toMatchObject({ status: 'rotated', grace_used: true });
    expect(await family(r1)).toEqual(['active', 'active', 'rotated', 'rotated']);
  });
});

describe('AC2b refresh.grace-once', () => {
  it('tenggang sudah dipakai → pemakaian kedua <30 dtk = 401, R2 & R3 revoked, 1 audit', async () => {
    const r1 = (await login(dev.K1)).refreshToken;
    const r2 = (await rotate(r1)).refreshToken;
    advance(2 * SEC);
    const r3 = (await rotate(r1)).refreshToken;
    advance(8 * SEC);
    expect(rejected(await refresh(r1))).toEqual(GENERIC_401);
    expect([(await rowOf(r2))?.status, (await rowOf(r3))?.status]).toEqual(['revoked', 'revoked']);
    expect(await audits('auth.refresh_reuse', r1)).toBe(1);
  });

  it('tiga refresh paralel dengan R1 dalam tenggang → tepat satu 200, sisanya 401, family dicabut, 1 audit', async () => {
    const r1 = (await login(dev.K1)).refreshToken;
    await rotate(r1);
    advance(5 * SEC);
    const out = await Promise.all([refresh(r1), refresh(r1), refresh(r1)]);
    expect(out.map((r) => r.statusCode).sort()).toEqual([200, 401, 401]);
    expect(new Set(await family(r1))).toEqual(new Set(['revoked']));
    expect(await audits('auth.refresh_reuse', r1)).toBe(1);
  });

  it('setelan grace 0 → token rotated langsung dianggap pakai ulang', async () => {
    await setSetting('auth.refresh_reuse_grace_seconds', 0);
    try {
      const r1 = (await login(dev.K1)).refreshToken;
      await rotate(r1);
      expect(rejected(await refresh(r1))).toEqual(GENERIC_401);
      expect(await audits('auth.refresh_reuse', r1)).toBe(1);
    } finally {
      await setSetting('auth.refresh_reuse_grace_seconds', 30);
    }
  });
});

describe('AC2c refresh.reuse-commit', () => {
  it('setelah 401 pakai ulang, koneksi lain melihat family revoked + audit (tidak ikut rollback)', async () => {
    const s1 = (await login(dev.K1)).refreshToken;
    await rotate(s1);
    advance(45 * SEC);
    const res = await refresh(s1);
    expect(res.statusCode).toBe(401);
    const other = await h.db.connect('admin');
    try {
      const { rows } = await other.query<{ statuses: string[]; audits: number }>(
        `select array(select status::text from iam.auth_session s where s.family_id = f.family_id) as statuses,
                (select count(*)::int from platform.audit_log a
                  where a.action = 'auth.refresh_reuse' and a.after->>'familyId' = f.family_id::text) as audits
           from (select family_id from iam.auth_session where refresh_token_hash = $1) f`,
        [sha(s1)],
      );
      expect(rows[0]).toEqual({ statuses: ['revoked', 'revoked'], audits: 1 });
    } finally {
      await other.end();
    }
  });
});

describe('AC3 refresh.binding + refresh.expiry', () => {
  it('token K1 dikirim dengan token perangkat K2 → 401, token tidak dipakai (K1 tetap bisa)', async () => {
    const r1 = (await login(dev.K1)).refreshToken;
    expect(rejected(await refresh(r1, dev.K2))).toEqual(GENERIC_401);
    expect(await family(r1)).toEqual(['active']);
    expect((await logout(r1, dev.K2)).statusCode).toBe(204);
    expect(await family(r1)).toEqual(['active']);
    await rotate(r1);
  });

  it('K1 dicabut → 401 DEVICE_REVOKED, token tidak dipakai', async () => {
    const r1 = (await login(dev.K1)).refreshToken;
    await admin.query(`update device.device set status = 'revoked' where id = $1`, [
      I.device.A_SNP_K1,
    ]);
    try {
      const res = await refresh(r1);
      expect([res.statusCode, ApiErrorSchema.parse(res.json()).code]).toEqual([
        401,
        'DEVICE_REVOKED',
      ]);
      expect(await family(r1)).toEqual(['active']);
    } finally {
      await admin.query(`update device.device set status = 'active' where id = $1`, [
        I.device.A_SNP_K1,
      ]);
    }
  });

  it('Sari dinonaktifkan → 401, family revoked + audit auth.session_revoked; aktif lagi tetap 401', async () => {
    const r1 = (await login(dev.K1)).refreshToken;
    const r2 = (await rotate(r1)).refreshToken;
    await admin.query(`update iam."user" set status = 'disabled' where id = $1`, [I.user.Sari]);
    try {
      expect(rejected(await refresh(r2))).toEqual(GENERIC_401);
    } finally {
      await admin.query(`update iam."user" set status = 'active' where id = $1`, [I.user.Sari]);
    }
    expect(await family(r1)).toEqual(['revoked', 'revoked']);
    expect(await audits('auth.session_revoked', r1)).toBe(1);
    expect(rejected(await refresh(r2))).toEqual(GENERIC_401);
  });

  it('masa diam: refresh pada 4 jam − 1 dtk → 200; 4 jam tanpa refresh → 401 tanpa perubahan', async () => {
    const r1 = (await login(dev.K1)).refreshToken;
    advance(4 * HOUR - SEC);
    const r2 = (await rotate(r1)).refreshToken;
    advance(4 * HOUR);
    expect(rejected(await refresh(r2))).toEqual(GENERIC_401);
    expect(await family(r1)).toEqual(['active', 'rotated']);
  });

  it('auth.pos_session_max_hours=8: refresh pada jam ke-8 + 1 dtk → 401 walau expires_at belum lewat', async () => {
    await setSetting('auth.pos_session_max_hours', 8);
    try {
      const t0 = clock.t.getTime();
      const r1 = (await login(dev.K1)).refreshToken;
      advance(3 * HOUR);
      const r2 = (await rotate(r1)).refreshToken;
      advance(3 * HOUR);
      const r3 = await rotate(r2);
      // Batas pakai yang dikirim ke klien dipotong umur maksimum sesi.
      expect(r3.refreshExpiresAt).toBe(new Date(t0 + 8 * HOUR).toISOString());
      advance(2 * HOUR + SEC);
      expect(rejected(await refresh(r3.refreshToken))).toEqual(GENERIC_401);
      const row = await rowOf(r3.refreshToken);
      expect(row?.status).toBe('active');
      expect(row?.expires_at.getTime()).toBeGreaterThan(clock.t.getTime());
      expect(row?.family_expires_at.getTime()).toBe(t0 + 8 * HOUR);
    } finally {
      await setSetting('auth.pos_session_max_hours', 16);
    }
  });
});

describe('AC4 refresh.tenant-isolation', () => {
  it('refresh token Dewi (B) dengan token perangkat A·SNP·K1 → 401, baris B tidak berubah', async () => {
    const d1 = (await login(dev.B1, I.userB.Dewi)).refreshToken;
    const snapshot = () =>
      admin.query(`select * from iam.auth_session where tenant_id = $1 order by id`, [I.tenant.B]);
    const before = (await snapshot()).rows;
    expect(rejected(await refresh(d1, dev.K1))).toEqual(GENERIC_401);
    expect((await logout(d1, dev.K1)).statusCode).toBe(204);
    expect((await snapshot()).rows).toEqual(before);
    // withTenant(A) tidak melihat auth_session B (RLS), walau hash diketahui.
    const seen = await h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
      tx.execute<{ tenant_id: string; n: number }>(
        sql`select tenant_id, count(*)::int as n from iam.auth_session group by tenant_id`,
      ),
    );
    expect(seen.rows.map((r) => r.tenant_id)).toEqual([I.tenant.A]);
    const byHash = await h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
      tx.execute(sql`select 1 from iam.auth_session where refresh_token_hash = ${sha(d1)}`),
    );
    expect(byHash.rows).toEqual([]);
    // Di perangkat B sendiri token Dewi tetap berlaku (tidak terbakar).
    await rotate(d1, dev.B1);
  });

  it('app tidak bisa menghapus atau mengubah kolom non-status; transisi revoked → active ditolak', async () => {
    const r1 = (await login(dev.K1)).refreshToken;
    const asA = (q: ReturnType<typeof sql>) =>
      h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) => tx.execute(q));
    expect(
      await sqlState(asA(sql`delete from iam.auth_session where refresh_token_hash = ${sha(r1)}`)),
    ).toBe('42501');
    const other = sha(randomBytes(32).toString('base64url'));
    expect(
      await sqlState(
        asA(
          sql`update iam.auth_session set refresh_token_hash = ${other} where refresh_token_hash = ${sha(r1)}`,
        ),
      ),
    ).toBe('23514');
    expect(
      await sqlState(
        asA(
          sql`update iam.auth_session set family_expires_at = family_expires_at + interval '1 day'
                where refresh_token_hash = ${sha(r1)}`,
        ),
      ),
    ).toBe('23514');
    expect((await logout(r1)).statusCode).toBe(204);
    expect(
      await sqlState(
        asA(
          sql`update iam.auth_session set status = 'active' where refresh_token_hash = ${sha(r1)}`,
        ),
      ),
    ).toBe('23514');
  });
});

describe('logout (Kunci)', () => {
  it('family revoked, refresh berikutnya 401; idempoten; token tak dikenal → 204', async () => {
    const r1 = (await login(dev.K1)).refreshToken;
    const r2 = (await rotate(r1)).refreshToken;
    const res = await logout(r2);
    expect([res.statusCode, res.body]).toEqual([204, '']);
    expect(await family(r1)).toEqual(['revoked', 'revoked']);
    expect(rejected(await refresh(r2))).toEqual(GENERIC_401);
    expect((await logout(r2)).statusCode).toBe(204);
    expect((await logout(randomBytes(32).toString('base64url'))).statusCode).toBe(204);
    expect(await audits('auth.refresh_reuse', r1)).toBe(0);
  });
});
