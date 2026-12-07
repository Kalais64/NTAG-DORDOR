// CORE_IAM-003 AC1–AC4: AuthGuard menolak access token staf nonaktif / dicabut dari outlet di request berikutnya
// (lewat HTTP, Fastify inject, Postgres asli role app + RLS, jam palsu). AC5 (FE, e2e) di apps/staff.
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, StaffListResponseSchema } from '@seduhin/contracts';
import { E1_IDS, E1_ORDER } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { appModule } from '../src/app.module.js';
import { CoreDeviceModule } from '../src/modules/core-device/index.js';
import { TokenService, USER_STATUS_PORT } from '../src/platform/auth/index.js';
import type { UserStatusPort } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { PG_POOL, PlatformModule } from '../src/platform/platform.module.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { deviceTokenLines } from '../src/seed/device-tokens.js';
import { e1SeedDevices } from '../src/seed/e1.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const clock = {
  t: new Date('2026-12-02T01:05:00Z'),
  now() {
    return this.t;
  },
};

interface Who {
  tid: string;
  oid: string;
  did: string;
  sub: string;
}
const K1 = { tid: I.tenant.A, oid: I.outlet.A_SNP, did: I.device.A_SNP_K1 };
const SARI: Who = { ...K1, sub: I.user.Sari };
const BIMA: Who = { ...K1, sub: I.user.Bima };
const RINA: Who = { ...K1, sub: I.user.Rina };
const DEWI: Who = {
  tid: I.tenant.B,
  oid: I.outlet.B_SNP,
  did: I.deviceB.B_SNP_K1,
  sub: I.userB.Dewi,
};

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;
let port: UserStatusPort;
let deviceK1 = '';

const bearer = async (w: Who) => `Bearer ${(await tokens.signAccess({ ...w, ver: 1 })).token}`;
const call = (method: 'GET' | 'POST', url: string, auth: string, payload?: object, key?: string) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url,
      payload,
      headers: { authorization: auth, ...(key === undefined ? {} : { 'idempotency-key': key }) },
    });
const get = async (w: Who, url: string) => call('GET', url, await bearer(w));
const err = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json());
const rejected = (res: { statusCode: number; json(): unknown }) => [
  res.statusCode,
  err(res).code,
  err(res).message,
];
/** 401 umum, sama persis dengan access token kedaluwarsa (alasan tidak bocor ke klien). */
const GENERIC_401 = [401, 'UNAUTHENTICATED', 'Sesi tidak sah atau kedaluwarsa'];

const setStatus = (userId: string, status: 'active' | 'disabled') =>
  admin.query(`update iam."user" set status = $2 where id = $1`, [userId, status]);
const counts = async () =>
  (
    await admin.query<Record<string, number>>(`select
      (select count(*) from pos."order")::int as orders,
      (select count(*) from pos.payment)::int as payments,
      (select count(*) from platform.outbox_event)::int as events,
      (select count(*) from platform.idempotency_record)::int as keys`)
  ).rows[0];

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app')), { clock }), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
  tokens = app.get(TokenService);
  port = app.get<UserStatusPort>(USER_STATUS_PORT);
  const devices = e1SeedDevices();
  const lines = await deviceTokenLines(tokens, devices);
  const i = devices.findIndex((d) => d.deviceId === I.device.A_SNP_K1);
  deviceK1 = lines[i]?.split('\t')[1] ?? '';
  const opened = await call('POST', '/api/shifts/open', await bearer(SARI), { id: uuidv7() });
  if (opened.statusCode !== 201) throw new Error(`buka shift gagal: ${opened.body}`);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const u of [I.user.Sari, I.userB.Dewi]) await setStatus(u, 'active');
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('AC1 auth-guard.user-status', () => {
  it('Sari dinonaktifkan → 401 di request berikutnya; aktif lagi → token lama berlaku', async () => {
    const auth = await bearer(SARI);
    expect((await call('GET', '/api/pos/catalog', auth)).statusCode).toBe(200);
    await setStatus(I.user.Sari, 'disabled');
    expect(rejected(await call('GET', '/api/pos/catalog', auth))).toEqual(GENERIC_401);
    expect((await get(BIMA, '/api/pos/catalog')).statusCode).toBe(200); // staf lain di perangkat sama
    await setStatus(I.user.Sari, 'active');
    expect((await call('GET', '/api/pos/catalog', auth)).statusCode).toBe(200);
  });

  it('POST /pos/orders + Idempotency-Key oleh staf nonaktif → 401 tanpa order, payment, outbox, idempotency_record', async () => {
    const auth = await bearer(SARI);
    await setStatus(I.user.Sari, 'disabled');
    const before = await counts();
    const key = uuidv7();
    const res = await call('POST', '/api/pos/orders', auth, E1_ORDER.requestA_SNP, key);
    expect(rejected(res)).toEqual(GENERIC_401);
    expect(await counts()).toEqual(before);
    // Kunci tidak "terbakar": setelah aktif lagi, kunci yang sama diproses normal.
    await setStatus(I.user.Sari, 'active');
    const ok = await call('POST', '/api/pos/orders', auth, E1_ORDER.requestA_SNP, key);
    expect(ok.statusCode).toBe(201);
  });
});

describe('AC2 auth-guard.user-outlet', () => {
  it('penugasan Sari ke SNP dihapus → 401; Rina (Owner, semua outlet) di perangkat sama → 200', async () => {
    const { rows } = await admin.query<Record<string, unknown>>(
      `delete from iam.user_outlet_role where user_id = $1 and outlet_id = $2 returning *`,
      [I.user.Sari, I.outlet.A_SNP],
    );
    expect(rows).toHaveLength(1);
    try {
      expect(rejected(await get(SARI, '/api/shifts/current'))).toEqual(GENERIC_401);
      expect((await get(RINA, '/api/shifts/current')).statusCode).toBe(200);
    } finally {
      const r = rows[0] ?? {};
      await admin.query(
        `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id) values ($1, $2, $3, $4, $5)`,
        [r.id, r.tenant_id, r.user_id, r.role_id, r.outlet_id],
      );
    }
    expect((await get(SARI, '/api/shifts/current')).statusCode).toBe(200);
  });

  it('Joko (ditugaskan A·KMG saja) dengan token outlet A·SNP → 401', async () => {
    expect(rejected(await get({ ...K1, sub: I.user.Joko }, '/api/shifts/current'))).toEqual(
      GENERIC_401,
    );
  });

  it('Owner dibatasi ke satu outlet → outlet lain 401', async () => {
    await admin.query(
      `update iam.user_outlet_role set outlet_id = $2 where user_id = $1 and outlet_id is null`,
      [I.user.Rina, I.outlet.A_KMG],
    );
    try {
      expect(rejected(await get(RINA, '/api/shifts/current'))).toEqual(GENERIC_401);
    } finally {
      await admin.query(
        `update iam.user_outlet_role set outlet_id = null where user_id = $1 and outlet_id = $2`,
        [I.user.Rina, I.outlet.A_KMG],
      );
    }
    expect((await get(RINA, '/api/shifts/current')).statusCode).toBe(200);
  });
});

describe('AC3 user-status.adapter.tenant-isolation', () => {
  it('Dewi (B) dinonaktifkan → Sari (A, PIN sama) tetap 200, Dewi 401', async () => {
    expect((await get(DEWI, '/api/shifts/current')).statusCode).toBe(200);
    await setStatus(I.userB.Dewi, 'disabled');
    expect((await get(SARI, '/api/shifts/current')).statusCode).toBe(200);
    expect(rejected(await get(DEWI, '/api/shifts/current'))).toEqual(GENERIC_401);
  });

  it('adapter di withTenant(A) untuk Dewi → inactive (RLS); di withTenant(B) → active', async () => {
    const check = (tenantId: string, userId: string, outletId: string) =>
      h.tenantDb.withTenant(forSeed(tenantId, { outletId }), (tx) =>
        port.check(tx, userId, outletId),
      );
    expect(await check(I.tenant.A, I.userB.Dewi, I.outlet.B_SNP)).toBe('inactive');
    expect(await check(I.tenant.A, I.userB.Dewi, I.outlet.A_SNP)).toBe('inactive');
    expect(await check(I.tenant.B, I.userB.Dewi, I.outlet.B_SNP)).toBe('active');
    expect(await check(I.tenant.B, I.user.Sari, I.outlet.A_SNP)).toBe('inactive');
    expect(await check(I.tenant.A, I.user.Sari, I.outlet.A_SNP)).toBe('active');
  });

  it('token sah ditandatangani dengan `sub` milik tenant lain → 401 (baca & tulis)', async () => {
    const before = await counts();
    const forged: Who[] = [
      { ...K1, sub: I.userB.Dewi }, // tid A, user B
      { ...DEWI, sub: I.user.Sari }, // tid B, user A
    ];
    for (const w of forged) {
      expect(rejected(await get(w, '/api/shifts/current'))).toEqual(GENERIC_401);
      const res = await call(
        'POST',
        '/api/pos/orders',
        await bearer(w),
        E1_ORDER.requestA_SNP,
        uuidv7(),
      );
      expect(rejected(res)).toEqual(GENERIC_401);
    }
    expect(await counts()).toEqual(before);
  });
});

describe('AC4 auth-guard.user-status (jalur token perangkat) + app.bootstrap', () => {
  const failed = async () =>
    (
      await admin.query<{ n: number }>(
        'select pin_failed_count as n from iam."user" where id = $1',
        [I.user.Sari],
      )
    ).rows[0]?.n;

  it('Sari nonaktif: GET /pos/staff (Device) 200 tanpa Sari, POST /auth/pin 401 INVALID_CREDENTIALS; port tidak dipanggil', async () => {
    const spy = vi.spyOn(port, 'check');
    await setStatus(I.user.Sari, 'disabled');
    const before = await failed();
    const list = await call('GET', '/api/pos/staff', `Device ${deviceK1}`);
    expect(list.statusCode).toBe(200);
    expect(StaffListResponseSchema.parse(list.json()).staff.map((s) => s.id)).not.toContain(
      I.user.Sari,
    );
    const pin = await call('POST', '/api/auth/pin', `Device ${deviceK1}`, {
      userId: I.user.Sari,
      pin: '111111',
    });
    expect([pin.statusCode, err(pin).code]).toEqual([401, 'INVALID_CREDENTIALS']);
    expect(await failed()).toBe(before);
    expect(spy).not.toHaveBeenCalled();
    // Bearer memanggil port tepat sekali per request.
    await get(BIMA, '/api/pos/staff');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('NFR: Bearer = satu transaksi guard yang sama dengan Device, tambahan tepat satu query', async () => {
    const pool = app.get<pg.Pool>(PG_POOL);
    const n = { connects: 0, queries: 0 };
    const wrapped = new WeakSet<object>();
    const connect = pool.connect.bind(pool) as () => Promise<pg.PoolClient>;
    vi.spyOn(pool, 'connect').mockImplementation((async () => {
      n.connects++;
      const client = await connect();
      if (!wrapped.has(client)) {
        // Klien pool dipakai ulang: bungkus sekali saja (penghitung tidak berpengaruh setelah test).
        wrapped.add(client);
        const q = client.query.bind(client) as (...a: unknown[]) => unknown;
        client.query = ((...a: unknown[]) => {
          n.queries++;
          return q(...a);
        }) as never;
      }
      return client;
    }) as never);
    const measure = async (auth: string) => {
      n.connects = 0;
      n.queries = 0;
      const res = await call('GET', '/api/pos/staff', auth);
      expect(res.statusCode).toBe(200);
      return { ...n };
    };
    const auth = await bearer(BIMA);
    await measure(auth); // pemanasan (last_seen_at)
    const device = await measure(`Device ${deviceK1}`);
    const user = await measure(auth);
    expect(user).toEqual({ connects: device.connects, queries: device.queries + 1 });
  });

  it('USER_STATUS_PORT tidak terdaftar → app gagal start', async () => {
    await expect(
      createApp(
        PlatformModule.forRoot(testConfig(h.db.url('app')), { imports: [CoreDeviceModule] }),
        { corsOrigins: [], logger: false },
      ),
    ).rejects.toThrow(/USER_STATUS_PORT|AuthGuard/);
  });
});
