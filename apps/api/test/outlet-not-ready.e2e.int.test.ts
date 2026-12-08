// CORE_POS-004 AC4 (outlet-not-ready.e2e): outlet KMG tanpa setelan bawaan (handler `OutletCreated` belum jalan) →
// buka shift / shift kini / order tunai = 409 OUTLET_NOT_READY tanpa tulisan; setelah handler asli → 201.
// Seed E1 (CORE_IAM-001 + bagian 2), lalu setelan KMG dihapus (admin) untuk meniru outlet baru.
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, OUTLET_CREATED } from '@seduhin/contracts';
import { E1_IDS, E1_ORDER } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { runOutboxJob } from '../src/platform/jobs/run-job.js';
import { outbox } from '../src/platform/outbox/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { POS_DEFAULTS, SHIFT_DEFAULTS } from './outlet-defaults-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const KMG = I.outlet.A_KMG;
const JOKO = { tid: I.tenant.A, oid: KMG, did: I.device.A_KMG_K1, sub: I.user.Joko };
const clock = {
  t: new Date('2026-12-02T01:00:30Z'),
  now() {
    return this.t;
  },
};
let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;
let eventId: string;

const call = async (method: 'GET' | 'POST', url: string, payload?: object, key?: string) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url,
      payload,
      headers: {
        authorization: `Bearer ${(await tokens.signAccess({ ...JOKO, ver: 1 })).token}`,
        ...(key === undefined ? {} : { 'idempotency-key': key }),
      },
    });
const order = () => call('POST', '/api/pos/orders', E1_ORDER.requestA_SNP, uuidv7());
const code = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json()).code;
const counts = async () =>
  (
    await admin.query<Record<string, number>>(`select
      (select count(*) from pos."order")::int as orders,
      (select count(*) from platform.idempotency_record)::int as keys,
      (select count(*) from shift.shift)::int as shifts,
      (select count(*) from shift.business_day)::int as days`)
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
  for (const t of [
    'pos.outlet_tax_settings',
    'pos.outlet_payment_method',
    'shift.outlet_shift_settings',
  ])
    await admin.query(`delete from ${t} where outlet_id = $1`, [KMG]);
  eventId = await h.tenantDb.withTenant(forSeed(I.tenant.A, { outletId: KMG }), async (tx) => {
    const payload = {
      outletId: KMG,
      code: 'KMG',
      name: 'Kemang',
      timezone: 'Asia/Jakarta',
      dayCutoff: '04:00',
    };
    return (await outbox.add(tx, { ...OUTLET_CREATED, payload }, { outletId: KMG })).eventId;
  });
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('outlet-not-ready.e2e (AC4)', () => {
  it('tanpa setelan shift: shift kini + buka shift (dengan/tanpa kas awal) → 409, tanpa shift/hari usaha', async () => {
    const before = await counts();
    const cur = await call('GET', '/api/shifts/current');
    expect([cur.statusCode, code(cur)]).toEqual([409, 'OUTLET_NOT_READY']);
    for (const body of [{ id: uuidv7() }, { id: uuidv7(), openingFloat: 150_000 }]) {
      const res = await call('POST', '/api/shifts/open', body);
      expect([res.statusCode, code(res)]).toEqual([409, 'OUTLET_NOT_READY']);
    }
    expect(await counts()).toEqual(before);
  });

  it('setelah handler core-shift → buka shift 201; order tanpa pajak/metode cash → 409 tanpa order/idempotency_record', async () => {
    await runOutboxJob(h.tenantDb, SHIFT_DEFAULTS, { eventId, tenantId: I.tenant.A });
    const opened = await call('POST', '/api/shifts/open', { id: uuidv7() });
    expect(opened.statusCode).toBe(201);

    const before = await counts();
    const res = await order();
    expect([res.statusCode, code(res)]).toEqual([409, 'OUTLET_NOT_READY']);
    expect(await counts()).toEqual(before);
  });

  it('pajak ada tetapi metode cash belum ada → 409; setelah handler core-pos → order 201', async () => {
    await admin.query(
      `insert into pos.outlet_tax_settings (id, tenant_id, outlet_id) values ($1, $2, $3)`,
      [uuidv7(), I.tenant.A, KMG],
    );
    const before = await counts();
    const res = await order();
    expect([res.statusCode, code(res)]).toEqual([409, 'OUTLET_NOT_READY']);
    expect(await counts()).toEqual(before);

    await runOutboxJob(h.tenantDb, POS_DEFAULTS, { eventId, tenantId: I.tenant.A });
    const ok = await order();
    expect(ok.statusCode).toBe(201);
    expect((await counts())?.orders).toBe((before?.orders ?? 0) + 1);
  });
});
