// CORE_IAM-001 AC1–AC4 lewat HTTP (Fastify inject) di Postgres asli (role app, RLS), jam palsu.
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiErrorSchema,
  PinLoginResponseSchema,
  StaffListResponseSchema,
} from '@seduhin/contracts';
import { E1_IDS, E1_STAFF } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { CoreIam, OutletNotFoundError } from '../src/modules/core-iam/index.js';
import { TokenService, parseKeyring } from '../src/platform/auth/index.js';
import { createApp } from '../src/platform/http/create-app.js';
import { deviceTokenLines } from '../src/seed/device-tokens.js';
import { E1_TENANTS, e1SeedDevices } from '../src/seed/e1.js';
import { PlatformModule } from '../src/platform/platform.module.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { testConfig, testKeyEntry } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const MIN = 60_000;
const clock = {
  t: new Date('2026-12-04T02:00:00.000Z'),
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
let tokens: TokenService;
const dev: Record<string, string> = {};

interface Inject {
  method: 'GET' | 'POST';
  url: string;
  auth?: string;
  payload?: unknown;
}
const call = (o: Inject) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: o.method,
      url: o.url,
      payload: o.payload as object | undefined,
      headers: o.auth === undefined ? {} : { authorization: o.auth },
    });
const login = (device: string, userId: string, pin: string, extra: object = {}) =>
  call({
    method: 'POST',
    url: '/api/auth/pin',
    auth: `Device ${device}`,
    payload: { userId, pin, ...extra },
  });
const staff = (auth: string) => call({ method: 'GET', url: '/api/pos/staff', auth });
const err = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json());
const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString()) as Record<
    string,
    unknown
  >;

async function userRow(id: string) {
  const { rows } = await admin.query<{ n: number; locked: Date | null }>(
    'select pin_failed_count as n, pin_locked_until as locked from iam."user" where id = $1',
    [id],
  );
  return rows[0];
}
async function lockAudits(userId: string) {
  const { rows } = await admin.query<{ n: number }>(
    `select count(*)::int as n from platform.audit_log where action = 'auth.pin_locked' and entity_id = $1`,
    [userId],
  );
  return rows[0]?.n ?? -1;
}
async function setPinSettings(max: number | null, minutes: number | null) {
  await admin.query(`delete from platform.platform_setting where key like 'auth.pin_%'`);
  if (max !== null && minutes !== null) {
    await admin.query(
      `insert into platform.platform_setting (key, value) values ('auth.pin_max_attempts', $1), ('auth.pin_lock_minutes', $2)`,
      [JSON.stringify(max), JSON.stringify(minutes)],
    );
  }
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
  tokens = app.get(TokenService);
  // Token perangkat lewat helper yang sama dengan `db:seed:e1`, klaim dari baris seed.
  const devices = e1SeedDevices();
  const lines = await deviceTokenLines(tokens, devices);
  const byId = new Map(devices.map((d, i) => [d.deviceId, lines[i]?.split('\t')[1] ?? '']));
  dev.A_SNP_K1 = byId.get(I.device.A_SNP_K1) ?? '';
  dev.A_SNP_K2 = byId.get(I.device.A_SNP_K2) ?? '';
  dev.B_SNP_K1 = byId.get(I.deviceB.B_SNP_K1) ?? '';
  dev.B_SNP_K9 = byId.get(I.deviceB.B_SNP_K9) ?? '';
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('AC1 pin-login.success', () => {
  it('Sari di A·SNP·K1 → 200, JWT tid/oid/did/sub, exp +15 mnt, izin kasir', async () => {
    const res = await login(dev.A_SNP_K1 ?? '', I.user.Sari, '111111');
    expect(res.statusCode).toBe(200);
    // Respons pembawa token tidak boleh di-cache / bocor lewat Referer (QA-E1-01).
    expect(res.headers).toMatchObject({
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    });
    const body = PinLoginResponseSchema.parse(res.json());
    expect(body.user).toEqual({
      id: I.user.Sari,
      displayName: 'Sari',
      roleCode: 'kasir',
      permissions: ['pos.order.create', 'pos.payment.cash', 'shift.open'],
    });
    const c = claimsOf(body.accessToken);
    expect(c).toMatchObject({
      kind: 'pos_pin',
      sub: I.user.Sari,
      tid: I.tenant.A,
      oid: I.outlet.A_SNP,
      did: I.device.A_SNP_K1,
      ver: 1,
    });
    expect(c.iat).toBe(clock.t.getTime() / 1000);
    expect(Number(c.exp) - Number(c.iat)).toBe(900);
    const viaBearer = await staff(`Bearer ${body.accessToken}`);
    expect(viaBearer.statusCode).toBe(200);
  });

  it('body berisi tenantId/outletId → 400 VALIDATION (skema strict), tanpa menghitung', async () => {
    for (const extra of [{ tenantId: I.tenant.B }, { outletId: I.outlet.B_SNP }]) {
      const res = await login(dev.A_SNP_K1 ?? '', I.user.Sari, '000000', extra);
      expect(res.statusCode).toBe(400);
      expect(err(res).code).toBe('VALIDATION');
    }
    expect((await userRow(I.user.Sari))?.n).toBe(0);
  });

  it('tanpa header / skema salah / jenis token salah → 401 UNAUTHENTICATED', async () => {
    const access = PinLoginResponseSchema.parse(
      (await login(dev.A_SNP_K1 ?? '', I.user.Sari, '111111')).json(),
    ).accessToken;
    const cases = [
      await call({ method: 'GET', url: '/api/pos/staff' }),
      await staff(`Basic ${dev.A_SNP_K1 ?? ''}`),
      await staff(`Bearer ${dev.A_SNP_K1 ?? ''}`), // token perangkat sebagai Bearer
      await call({
        method: 'POST',
        url: '/api/auth/pin',
        auth: `Bearer ${access}`,
        payload: { userId: I.user.Sari, pin: '111111' },
      }),
    ];
    for (const res of cases) {
      expect(res.statusCode).toBe(401);
      expect(err(res).code).toBe('UNAUTHENTICATED');
    }
  });
});

describe('AC2 pin-login.lockout (jam palsu)', () => {
  it('max 3 / 5 mnt: 401 sisa 2, 1 → 423; PIN benar t+4m59s → 423; t+5m → 200; 1 audit', async () => {
    await setPinSettings(3, 5);
    const k1 = dev.A_SNP_K1 ?? '';
    const r1 = await login(k1, I.user.Sari, '000000');
    const r2 = await login(k1, I.user.Sari, '000000');
    expect([r1.statusCode, r2.statusCode]).toEqual([401, 401]);
    expect(
      [err(r1), err(r2)].map((e) => e.code === 'INVALID_CREDENTIALS' && e.details.attemptsLeft),
    ).toEqual([2, 1]);
    const t = clock.t.getTime();
    const r3 = await login(k1, I.user.Sari, '000000');
    expect(r3.statusCode).toBe(423);
    const e3 = err(r3);
    expect(e3.code === 'PIN_LOCKED' && e3.details.lockedUntil).toBe(
      new Date(t + 5 * MIN).toISOString(),
    );

    advance(4 * MIN + 59_000);
    const early = await login(k1, I.user.Sari, '111111');
    expect(early.statusCode).toBe(423);
    const eEarly = err(early);
    expect(eEarly.code === 'PIN_LOCKED' && eEarly.details.lockedUntil).toBe(
      new Date(t + 5 * MIN).toISOString(),
    );
    advance(1000);
    expect((await login(k1, I.user.Sari, '111111')).statusCode).toBe(200);
    expect(await lockAudits(I.user.Sari)).toBe(1);
    expect((await userRow(I.user.Sari))?.n).toBe(0);
  });

  it('5 percobaan salah paralel (max 3) → kunci tepat sekali', async () => {
    const res = await Promise.all(
      Array.from({ length: 5 }, () => login(dev.A_SNP_K1 ?? '', I.user.Rina, '000000')),
    );
    const statuses = res.map((r) => r.statusCode).sort();
    expect(statuses).toEqual([401, 401, 423, 423, 423]);
    expect(await lockAudits(I.user.Rina)).toBe(1);
    const row = await userRow(I.user.Rina);
    expect(row?.n).toBe(0);
    expect(row?.locked && row.locked > clock.t).toBe(true);
  });

  it('default (5 / 15 mnt): kunci di percobaan ke-5 selama 15 mnt', async () => {
    await setPinSettings(null, null);
    const k1 = dev.A_SNP_K1 ?? '';
    const left: number[] = [];
    for (let i = 0; i < 4; i++) {
      const e = err(await login(k1, I.user.Bima, '000000'));
      left.push(e.code === 'INVALID_CREDENTIALS' ? e.details.attemptsLeft : -1);
    }
    expect(left).toEqual([4, 3, 2, 1]);
    const t = clock.t.getTime();
    const fifth = await login(k1, I.user.Bima, '000000');
    expect(fifth.statusCode).toBe(423);
    const e = err(fifth);
    expect(e.code === 'PIN_LOCKED' && e.details.lockedUntil).toBe(
      new Date(t + 15 * MIN).toISOString(),
    );
  });
});

describe('AC3 device-token.verification + auth-guard.device-status', () => {
  it('(a) revoked → DEVICE_REVOKED; (b) klaim diubah, (c) ver usang, (d) kid asing → DEVICE_INVALID; tanpa menghitung', async () => {
    const [head = '', , sig = ''] = (dev.A_SNP_K1 ?? '').split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...claimsOf(dev.A_SNP_K1 ?? ''), oid: I.outlet.A_KMG }),
    ).toString('base64url');
    await admin.query('update device.device set token_version = 2 where id = $1', [
      I.device.A_SNP_K2,
    ]);
    const stranger = new TokenService(parseKeyring(testKeyEntry('asing')), clock);
    const foreignKid = await stranger.signDevice({
      typ: 'device',
      tid: I.tenant.A,
      oid: I.outlet.A_SNP,
      did: I.device.A_SNP_K1,
      ver: 1,
    });
    const cases: [string, string][] = [
      [dev.B_SNP_K9 ?? '', 'DEVICE_REVOKED'],
      [`${head}.${forged}.${sig}`, 'DEVICE_INVALID'],
      [dev.A_SNP_K2 ?? '', 'DEVICE_INVALID'],
      [foreignKid, 'DEVICE_INVALID'],
    ];
    for (const [token, code] of cases) {
      for (const res of [
        await staff(`Device ${token}`),
        await login(token, I.user.Sari, '000000'),
      ]) {
        expect(res.statusCode).toBe(401);
        expect(err(res).code).toBe(code);
      }
    }
    expect((await userRow(I.user.Sari))?.n).toBe(0);
    expect((await userRow(I.userB.Dewi))?.n).toBe(0);
  });

  it('access token PIN masih berlaku: perangkat dicabut / token_version naik → 401 di request berikutnya', async () => {
    const k1 = I.device.A_SNP_K1;
    const access = PinLoginResponseSchema.parse(
      (await login(dev.A_SNP_K1 ?? '', I.user.Sari, '111111')).json(),
    ).accessToken;
    expect((await staff(`Bearer ${access}`)).statusCode).toBe(200);
    try {
      await admin.query(`update device.device set status = 'revoked' where id = $1`, [k1]);
      const revoked = await staff(`Bearer ${access}`);
      expect([revoked.statusCode, err(revoked).code]).toEqual([401, 'DEVICE_REVOKED']);
      await admin.query(
        `update device.device set status = 'active', token_version = 2 where id = $1`,
        [k1],
      );
      const stale = await staff(`Bearer ${access}`);
      expect([stale.statusCode, err(stale).code]).toEqual([401, 'DEVICE_INVALID']);
    } finally {
      await admin.query(
        `update device.device set status = 'active', token_version = 1 where id = $1`,
        [k1],
      );
    }
    expect((await staff(`Bearer ${access}`)).statusCode).toBe(200);
    advance(15 * MIN); // kedaluwarsa
    const expired = await staff(`Bearer ${access}`);
    expect([expired.statusCode, err(expired).code]).toEqual([401, 'UNAUTHENTICATED']);
  });

  it('device.last_seen_at ditulis paling cepat tiap 60 dtk', async () => {
    const seen = async () =>
      (
        await admin.query<{ s: Date }>(
          'select last_seen_at as s from device.device where id = $1',
          [I.deviceB.B_SNP_K1],
        )
      ).rows[0]?.s;
    await staff(`Device ${dev.B_SNP_K1 ?? ''}`);
    const first = await seen();
    expect(first?.getTime()).toBe(clock.t.getTime());
    advance(30_000);
    await staff(`Device ${dev.B_SNP_K1 ?? ''}`);
    expect((await seen())?.getTime()).toBe(first?.getTime());
    advance(31_000);
    await staff(`Device ${dev.B_SNP_K1 ?? ''}`);
    expect((await seen())?.getTime()).toBe(clock.t.getTime());
  });
});

describe('AC4 pin-login.tenant-outlet-isolation + outlet-clock.facade', () => {
  it('Dewi (tenant B) di perangkat A → 401 INVALID_CREDENTIALS, hitungan Dewi tetap 0', async () => {
    const res = await login(dev.A_SNP_K1 ?? '', I.userB.Dewi, '111111');
    expect(res.statusCode).toBe(401);
    expect(err(res).code).toBe('INVALID_CREDENTIALS');
    expect((await userRow(I.userB.Dewi))?.n).toBe(0);
  });

  it('Joko (kasir A·KMG) di perangkat A·SNP → 403 USER_NOT_IN_OUTLET tanpa menambah hitungan', async () => {
    for (const pin of ['333333', '000000']) {
      const res = await login(dev.A_SNP_K1 ?? '', I.user.Joko, pin);
      expect(res.statusCode).toBe(403);
      expect(err(res).code).toBe('USER_NOT_IN_OUTLET');
    }
    expect((await userRow(I.user.Joko))?.n).toBe(0);
  });

  it('GET /pos/staff: B·SNP hanya Andi & Dewi; A·SNP Bima, Rina, Sari (+ outlet)', async () => {
    const b = await staff(`Device ${dev.B_SNP_K1 ?? ''}`);
    expect(StaffListResponseSchema.parse(b.json())).toEqual(E1_STAFF.B_SNP);
    const a = await staff(`Device ${dev.A_SNP_K1 ?? ''}`);
    expect(StaffListResponseSchema.parse(a.json())).toEqual(E1_STAFF.A_SNP);
  });

  it('CoreIam.outletClock: B·SNP di withTenant(A) → OUTLET_NOT_FOUND; B → Makassar 04:00; A·SNP → Jakarta 05:00', async () => {
    // CORE_IAM-009: facade menerima instan `at` dan mengembalikan tanggal usaha + jam tutup yang berlaku.
    const at = new Date('2026-12-07T20:30:00Z'); // 04:30 WITA / 03:30 WIB 8 Des → keduanya sebelum jam tutup
    await expect(
      h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
        CoreIam.outletClock(tx, I.outlet.B_SNP, at),
      ),
    ).rejects.toMatchObject({ code: 'OUTLET_NOT_FOUND' });
    await expect(
      h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
        CoreIam.outletClock(tx, I.outlet.B_SNP, at),
      ),
    ).rejects.toBeInstanceOf(OutletNotFoundError);
    expect(
      await h.tenantDb.withTenant(forSeed(I.tenant.B), (tx) =>
        CoreIam.outletClock(tx, I.outlet.B_SNP, at),
      ),
    ).toEqual({ timezone: 'Asia/Makassar', businessDate: '2026-12-08', cutoff: '04:00' });
    expect(
      await h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
        CoreIam.outletClock(tx, I.outlet.A_SNP, at),
      ),
    ).toEqual({ timezone: 'Asia/Jakarta', businessDate: '2026-12-07', cutoff: '05:00' });
    expect(E1_TENANTS.B.outlets[0]?.code).toBe('SNP');
  });
});

describe('asumsi keamanan (review CORE_IAM-001 M1)', () => {
  const ids = (res: { json(): unknown }) =>
    StaffListResponseSchema.parse(res.json()).staff.map((s) => s.id);

  it('user disabled → 401 INVALID_CREDENTIALS tanpa menghitung, tidak tampil di /pos/staff', async () => {
    const k1 = dev.A_SNP_K1 ?? '';
    const before = await userRow(I.user.Sari);
    await admin.query(`update iam."user" set status = 'disabled' where id = $1`, [I.user.Sari]);
    try {
      expect(ids(await staff(`Device ${k1}`))).not.toContain(I.user.Sari);
      for (const pin of ['111111', '000000']) {
        const res = await login(k1, I.user.Sari, pin);
        expect([res.statusCode, err(res).code]).toEqual([401, 'INVALID_CREDENTIALS']);
      }
      expect(await userRow(I.user.Sari)).toEqual({ ...before, n: 0 }); // hitungan & kunci tidak berubah
    } finally {
      await admin.query(`update iam."user" set status = 'active' where id = $1`, [I.user.Sari]);
    }
    expect(ids(await staff(`Device ${k1}`))).toContain(I.user.Sari);
  });

  it('user tanpa pin_hash tidak tampil di /pos/staff dan tidak bisa login', async () => {
    const k1 = dev.A_SNP_K1 ?? '';
    const { rows } = await admin.query<{ h: string }>(
      'select pin_hash as h from iam."user" where id = $1',
      [I.user.Sari],
    );
    await admin.query(`update iam."user" set pin_hash = null where id = $1`, [I.user.Sari]);
    try {
      expect(ids(await staff(`Device ${k1}`))).toEqual(
        E1_STAFF.A_SNP.staff.map((s) => s.id).filter((id) => id !== I.user.Sari),
      );
      const res = await login(k1, I.user.Sari, '111111');
      expect([res.statusCode, err(res).code]).toEqual([401, 'INVALID_CREDENTIALS']);
    } finally {
      await admin.query(
        `update iam."user" set pin_hash = $2, pin_failed_count = 0, pin_locked_until = null where id = $1`,
        [I.user.Sari, rows[0]?.h],
      );
    }
    expect(ids(await staff(`Device ${k1}`))).toContain(I.user.Sari);
  });

  it('perangkat pending / pindah outlet → 401 DEVICE_INVALID (staf & login), tanpa menghitung', async () => {
    const k2 = I.device.A_SNP_K2;
    await admin.query(`update device.device set token_version = 1 where id = $1`, [k2]);
    expect((await staff(`Device ${dev.A_SNP_K2 ?? ''}`)).statusCode).toBe(200);
    const changes: [string, string[]][] = [
      [`update device.device set status = 'pending' where id = $1`, [k2]], // belum dipasangkan
      [`update device.device set outlet_id = $2 where id = $1`, [k2, I.outlet.A_KMG]], // pindah outlet
    ];
    for (const [q, params] of changes) {
      await admin.query(q, params);
      try {
        for (const res of [
          await staff(`Device ${dev.A_SNP_K2 ?? ''}`),
          await login(dev.A_SNP_K2 ?? '', I.user.Sari, '000000'),
        ]) {
          expect([res.statusCode, err(res).code]).toEqual([401, 'DEVICE_INVALID']);
        }
      } finally {
        await admin.query(
          `update device.device set status = 'active', outlet_id = $2 where id = $1`,
          [k2, I.outlet.A_SNP],
        );
      }
    }
    expect((await userRow(I.user.Sari))?.n).toBe(0);
    expect((await staff(`Device ${dev.A_SNP_K2 ?? ''}`)).statusCode).toBe(200);
  });
});

describe('startup', () => {
  it('AuthGuard tanpa DeviceStatusPort terdaftar → app gagal start', async () => {
    await expect(
      createApp(PlatformModule.forRoot(testConfig(h.db.url('app'))), {
        corsOrigins: [],
        logger: false,
      }),
    ).rejects.toThrow(/DEVICE_STATUS_PORT|AuthGuard/);
  });
});
