// CORE_POS-007 AC1–AC3 lewat HTTP (Fastify inject) di Postgres asli (role app, RLS): modifier di POST /pos/orders,
// harga dihitung server, 409 PRICE_CHANGED, replay idempotensi, snapshot permanen, isolasi tenant.
// Seed: CORE_IAM-001 + E1 bagian 2; grup modifier di-seed superuser (catalog-modifier-support).
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiErrorSchema,
  IDEMPOTENT_REPLAYED_HEADER,
  OrderSubmittedV1Schema,
  PosCatalogResponseSchema,
} from '@seduhin/contracts';
import type { CreateCashOrderResponseSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { appModule } from '../src/app.module.js';
import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { testConfig } from './auth-support.js';
import { inTenant, seedGroup } from './catalog-modifier-support.js';
import { seedIam } from './iam-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const A = I.tenant.A;
const B = I.tenant.B;
const clock = {
  t: new Date('2026-12-02T01:00:30Z'),
  now() {
    return this.t;
  },
};
const SARI = { tid: A, oid: I.outlet.A_SNP, did: I.device.A_SNP_K1, sub: I.user.Sari };
const DEWI = { tid: B, oid: I.outlet.B_SNP, did: I.deviceB.B_SNP_K1, sub: I.userB.Dewi };
type Who = typeof SARI;
type OrderWire = z.input<typeof CreateCashOrderResponseSchema>;

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;
const o: Record<string, string> = {};
const teh = { product: uuidv7(), variant: uuidv7() };

const op = (code: string): string => {
  const id = o[code];
  if (!id) throw new Error(`opsi ${code} belum di-seed`);
  return id;
};
const sel = (...s: [string, number][]) => s.map(([c, qty]) => ({ optionId: op(c), qty }));
const latte = (modifiers: object[], qty = 2) => ({ variantId: I.catalogA.large, qty, modifiers });
const body = (lines: object[], extra: object = {}, tendered = 150_000) => ({
  serviceType: 'take_away',
  lines,
  payment: { kind: 'cash', tendered },
  ...extra,
});
/** Body AC1 (dibangun saat test berjalan: ID opsi ada setelah beforeAll). */
const ac1Body = () => body([latte(sel(['oat', 1], ['shot', 2]))], { expectedTotal: 133_500 });

const inject = async (
  w: Who,
  method: 'GET' | 'POST',
  url: string,
  payload?: object,
  key?: string,
) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url,
      ...(payload === undefined ? {} : { payload }),
      headers: {
        authorization: `Bearer ${(await tokens.signAccess({ ...w, ver: 1 })).token}`,
        ...(key === undefined ? {} : { 'idempotency-key': key }),
      },
    });
const order = (w: Who, b: object, key: string = uuidv7()) =>
  inject(w, 'POST', '/api/pos/orders', b, key);
const err = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json());
const invalid = (reason: string) => ({
  code: 'MODIFIER_SELECTION_INVALID',
  details: { issues: expect.arrayContaining([expect.objectContaining({ reason })]) as unknown },
});
const counts = async () =>
  (
    await admin.query<Record<string, number>>(`select
      (select count(*) from pos."order")::int as orders,
      (select count(*) from pos.order_line_modifier)::int as mods,
      (select count(*) from platform.outbox_event where type like 'Order%')::int as events,
      (select count(*) from platform.idempotency_record)::int as keys`)
  ).rows[0];
const modRows = async (orderId: string) =>
  (
    await admin.query<Record<string, unknown>>(
      `select m.tenant_id, m.outlet_id, m.modifier_option_id, m.group_name_snapshot, m.option_name_snapshot,
              m.price_delta, m.qty_per_unit
         from pos.order_line_modifier m join pos.order_line l on l.id = m.order_line_id
        where l.order_id = $1 order by m.option_name_snapshot`,
      [orderId],
    )
  ).rows;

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
  // Produk lain tenant A (taxable=false) dengan grup sendiri → opsinya tidak sah untuk Latte.
  await admin.query(
    `insert into catalog.product (id, tenant_id, category_id, name, taxable) values ($1, $2, $3, 'Teh', false)`,
    [teh.product, A, I.catalogA.kopi],
  );
  await admin.query(
    `insert into catalog.variant (id, tenant_id, product_id, sku, name, base_price)
     values ($1, $2, $3, 'TEH-R', 'Reguler', 20000)`,
    [teh.variant, A, teh.product],
  );
  const latteA = [I.catalogA.arenLatte];
  await seedGroup(
    admin,
    A,
    'Susu',
    {},
    [
      ['fresh', 'Fresh Milk', 0, { def: true, sort: 1 }],
      ['oat', 'Oat Milk', 8000, { sort: 2 }],
    ],
    latteA,
  );
  await seedGroup(
    admin,
    A,
    'Extra',
    { min: 0, max: 3, qty: 2 },
    [['shot', 'Extra Shot', 6000]],
    latteA,
  );
  await seedGroup(admin, A, 'Sirup', { min: 0 }, [['aren', 'Gula Aren', 3000]], [teh.product]);
  await seedGroup(
    admin,
    B,
    'Tambahan',
    { min: 0 },
    [['shotb', 'Shot B', 5000]],
    [I.catalogB.americano],
  );
  const { rows } = await admin.query<{ code: string; id: string }>(
    `select code, id from catalog.modifier_option`,
  );
  for (const r of rows) o[r.code] = r.id;
  for (const w of [SARI, DEWI]) {
    const opened = await inject(w, 'POST', '/api/shifts/open', { id: uuidv7() }, uuidv7());
    if (opened.statusCode !== 201) throw new Error(`buka shift gagal: ${opened.body}`);
  }
  clock.t = new Date('2026-12-02T01:05:00Z');
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

const ac1 = { key: uuidv7(), body: '', id: '' };

describe('AC1 create-order-modifiers.pricing', () => {
  it('A·SNP 2× Latte Large + Oat + 2× Extra Shot → 201, 133.500, kembali 16.500, 2 baris modifier, event', async () => {
    const res = await order(SARI, ac1Body(), ac1.key);
    expect(res.statusCode).toBe(201);
    const { order: ord } = res.json<OrderWire>();
    Object.assign(ac1, { body: res.body, id: ord.id });
    expect(ord.lines).toEqual([
      {
        lineNo: 1,
        productName: 'Aren Palm Latte',
        variantName: 'Large',
        unitPrice: 38_000,
        modifiersTotal: 20_000,
        modifiers: [
          {
            optionId: op('oat'),
            groupName: 'Susu',
            optionName: 'Oat Milk',
            priceDelta: 8000,
            qty: 1,
          },
          {
            optionId: op('shot'),
            groupName: 'Extra',
            optionName: 'Extra Shot',
            priceDelta: 6000,
            qty: 2,
          },
        ],
        qty: 2,
        gross: 116_000,
        discount: 0,
        net: 116_000,
      },
    ]);
    expect(ord.totals).toMatchObject({
      serviceCharge: 5_800,
      tax: 12_180,
      rounding: -480,
      grandTotal: 133_500,
    });
    expect(ord.payment).toMatchObject({ amount: 133_500, tendered: 150_000, change: 16_500 });
    expect(await modRows(ord.id)).toEqual([
      expect.objectContaining({
        option_name_snapshot: 'Extra Shot',
        price_delta: '6000',
        qty_per_unit: 2,
      }),
      expect.objectContaining({
        tenant_id: A,
        outlet_id: I.outlet.A_SNP,
        option_name_snapshot: 'Oat Milk',
        price_delta: '8000',
        qty_per_unit: 1,
      }),
    ]);
    const { rows } = await admin.query<{
      unit_price: string;
      modifiers_total: string;
      gross_amount: string;
    }>(`select unit_price, modifiers_total, gross_amount from pos.order_line where order_id = $1`, [
      ord.id,
    ]);
    expect(rows).toEqual([
      { unit_price: '38000', modifiers_total: '20000', gross_amount: '116000' },
    ]);
    const { rows: ev } = await admin.query<{ payload: unknown }>(
      `select payload from platform.outbox_event where type = 'OrderSubmitted' and payload->>'orderId' = $1`,
      [ord.id],
    );
    expect(OrderSubmittedV1Schema.parse(ev[0]?.payload).lines[0]?.modifiers).toEqual([
      { optionId: op('oat'), groupName: 'Susu', optionName: 'Oat Milk', qty: 1 },
      { optionId: op('shot'), groupName: 'Extra', optionName: 'Extra Shot', qty: 2 },
    ]);
  });

  it('produk taxable=false + modifier → tambahan opsi ikut tanpa PB1 (A·SNP)', async () => {
    const res = await order(
      SARI,
      body([{ variantId: teh.variant, qty: 1, modifiers: sel(['aren', 1]) }]),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json<OrderWire>().order.totals).toMatchObject({
      gross: 23_000,
      taxableNet: 0,
      tax: 0,
    });
  });

  it('B·SNP include (PB1 10%, SC 0%): Americano Medium + Shot B → 33.000, PB1 3.000', async () => {
    const line = { variantId: I.catalogB.medium, qty: 1, modifiers: sel(['shotb', 1]) };
    const res = await order(DEWI, body([line], { expectedTotal: 33_000 }));
    expect(res.statusCode).toBe(201);
    const ord = res.json<OrderWire>().order;
    expect(ord.lines[0]).toMatchObject({ unitPrice: 28_000, modifiersTotal: 5_000, gross: 33_000 });
    expect(ord.totals).toMatchObject({ grandTotal: 33_000, tax: 3_000 });
  });
});

describe('AC2 create-order-modifiers.rejections', () => {
  // Pilihan dibangun saat test berjalan (ID opsi baru ada setelah beforeAll).
  it.each([
    ['grup wajib Susu kosong', 'BELOW_MIN', () => latte([])],
    [
      'Extra Shot ×3 > maxQtyPerOption 2',
      'OPTION_QTY_ABOVE_MAX',
      () => latte(sel(['fresh', 1], ['shot', 3])),
    ],
    [
      'opsi grup produk lain (Gula Aren → Latte)',
      'OPTION_UNAVAILABLE',
      () => latte(sel(['fresh', 1], ['aren', 1])),
    ],
  ])('%s → 422 MODIFIER_SELECTION_INVALID %s, tanpa tulisan', async (_n, reason, line) => {
    const before = await counts();
    const res = await order(SARI, body([line()]));
    expect(res.statusCode).toBe(422);
    expect(err(res)).toMatchObject(invalid(reason));
    expect(await counts()).toEqual(before);
  });

  it.each([
    ['priceDelta di modifier', [latte([{ optionId: uuidv7(), qty: 1, priceDelta: 0 }])]],
    ['unitPrice di baris', [{ ...latte([]), unitPrice: 1 }]],
    ['modifiersTotal di baris', [{ ...latte([]), modifiersTotal: 0 }]],
  ])('%s → 400 VALIDATION (harga tidak bisa dikirim klien)', async (_n, lines) => {
    const before = await counts();
    const res = await order(SARI, body(lines));
    expect(res.statusCode).toBe(400);
    expect(err(res).code).toBe('VALIDATION');
    expect(await counts()).toEqual(before);
  });

  it('varian tidak sah diperiksa sebelum modifier → 422 VARIANT_NOT_FOUND', async () => {
    const res = await order(
      SARI,
      body([{ variantId: I.catalogB.medium, qty: 1, modifiers: sel(['oat', 1]) }]),
    );
    expect(err(res).code).toBe('VARIANT_NOT_FOUND');
  });
});

describe('AC2 create-order-modifiers.stale-price', () => {
  it('expectedTotal ≠ ditagih (tunai cukup ATAU kurang) → 409 PRICE_CHANGED, tanpa order/idempotensi', async () => {
    const before = await counts();
    const key = uuidv7();
    for (const tendered of [150_000, 1_000]) {
      const res = await order(
        SARI,
        body([latte(sel(['oat', 1], ['shot', 2]))], { expectedTotal: 133_000 }, tendered),
        key,
      );
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({
        code: 'PRICE_CHANGED',
        message: expect.any(String) as string,
        details: { payable: 133_500, catalogVersion: 1, taxSettingsVersion: 1 },
      });
    }
    expect(await counts()).toEqual(before);
    // Kunci yang sama tidak punya rekaman: body terkonfirmasi diproses baru (bukan replay/422).
    const ok = await order(SARI, ac1Body(), key);
    expect(ok.statusCode).toBe(201);
    expect(ok.headers[IDEMPOTENT_REPLAYED_HEADER.toLowerCase()]).toBeUndefined();
  });

  it('GET /pos/catalog catalogVersion naik setelah ubah katalog tenant A; 409 membawa versi baru; B tetap 1', async () => {
    const version = async (w: Who) =>
      PosCatalogResponseSchema.parse((await inject(w, 'GET', '/api/pos/catalog')).json())
        .catalogVersion;
    expect(await version(SARI)).toBe(1);
    await inTenant(h, A)((tx) => CoreCatalog.bumpVersionOnce(tx, 'modifier_change'));
    expect([await version(SARI), await version(DEWI)]).toEqual([2, 1]);
    const res = await order(SARI, { ...ac1Body(), expectedTotal: 1 });
    expect(err(res)).toMatchObject({ code: 'PRICE_CHANGED', details: { catalogVersion: 2 } });
  });
});

describe('AC2 create-order-modifiers.idempotency', () => {
  it('kunci sama + body sama → 201 replay byte-identik (1 order, 1 set modifier)', async () => {
    const before = await counts();
    const res = await order(SARI, ac1Body(), ac1.key);
    expect(res.statusCode).toBe(201);
    expect(res.headers[IDEMPOTENT_REPLAYED_HEADER.toLowerCase()]).toBe('true');
    expect(res.body).toBe(ac1.body);
    expect(await counts()).toEqual(before);
    expect(await modRows(ac1.id)).toHaveLength(2);
  });

  it('kunci sama + modifier beda → 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const other = body([latte(sel(['fresh', 1], ['shot', 2]))], { expectedTotal: 133_500 });
    const res = await order(SARI, other, ac1.key);
    expect(err(res).code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('AC3 create-order-modifiers.tenant-isolation', () => {
  it('A memakai opsi tenant B → 422 OPTION_UNAVAILABLE tanpa bocor nama/harga B; B memakai opsi A → 422', async () => {
    const res = await order(SARI, body([latte(sel(['fresh', 1], ['shotb', 1]))]));
    expect(res.json()).toEqual({
      code: 'MODIFIER_SELECTION_INVALID',
      message: expect.any(String) as string,
      details: { issues: [{ line: 0, optionId: op('shotb'), reason: 'OPTION_UNAVAILABLE' }] },
    });
    expect(res.body).not.toContain('Shot B');
    expect(res.body).not.toContain('5000');
    const resB = await order(
      DEWI,
      body([{ variantId: I.catalogB.medium, qty: 1, modifiers: sel(['oat', 1]) }]),
    );
    expect(err(resB).code).toBe('MODIFIER_SELECTION_INVALID');
  });

  it('withTenant(B) tidak membaca snapshot A; app UPDATE/DELETE order_line_modifier ditolak (42501)', async () => {
    const read = (t: string) =>
      inTenant(
        h,
        t,
      )(
        async (tx) =>
          (await tx.execute<{ t: string }>(sql`select tenant_id as t from pos.order_line_modifier`))
            .rows,
      );
    expect(new Set((await read(A)).map((r) => r.t))).toEqual(new Set([A]));
    expect((await read(B)).every((r) => r.t === B)).toBe(true);
    const { rows } = await admin.query<{ n: number }>(
      `select count(*)::int as n from pos.order_line_modifier where tenant_id = $1`,
      [A],
    );
    expect(rows[0]?.n).toBeGreaterThan(0);
    for (const stmt of [
      sql`update pos.order_line_modifier set price_delta = 0`,
      sql`delete from pos.order_line_modifier`,
    ])
      expect(await sqlState(inTenant(h, A)((tx) => tx.execute(stmt)))).toBe('42501');
  });
});

describe('AC1 create-order-modifiers.snapshot', () => {
  it('Oat diubah +10.000 lalu diarsipkan → snapshot order lama tetap 8.000; Oat kini OPTION_UNAVAILABLE', async () => {
    await admin.query(
      `update catalog.modifier_option set price_delta = 10000, name = 'Oat Baru' where id = $1`,
      [op('oat')],
    );
    await admin.query(`update catalog.modifier_option set status = 'archived' where id = $1`, [
      op('oat'),
    ]);
    expect(await modRows(ac1.id)).toContainEqual(
      expect.objectContaining({ option_name_snapshot: 'Oat Milk', price_delta: '8000' }),
    );
    const res = await order(SARI, body([latte(sel(['oat', 1]))]));
    expect(err(res)).toMatchObject(invalid('OPTION_UNAVAILABLE'));
  });
});
