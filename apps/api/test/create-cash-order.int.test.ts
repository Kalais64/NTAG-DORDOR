// CORE_POS-002 AC1–AC4 lewat HTTP (Fastify inject) di Postgres asli (role app, RLS), jam server palsu.
// Seed: CORE_IAM-001 (tenant, outlet, staf, perangkat) + E1 bagian 2 (katalog, pajak, metode bayar `cash`).
// Angka = fixture kontrak E1_ORDER (A·SNP = C-1 CORE_POS-001: ditagih Rp80.500, sama dengan yang ditampilkan FE).
import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiErrorSchema,
  IDEMPOTENT_REPLAYED_HEADER,
  OrderPaidV1Schema,
  OrderSubmittedV1Schema,
} from '@seduhin/contracts';
import type { CreateCashOrderResponseSchema } from '@seduhin/contracts';
import { E1_IDS, E1_ORDER } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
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

interface Who {
  tid: string;
  oid: string;
  did: string;
  sub: string;
}
const A_SNP = { tid: I.tenant.A, oid: I.outlet.A_SNP };
const SARI_K1: Who = { ...A_SNP, did: I.device.A_SNP_K1, sub: I.user.Sari };
const SARI_K2: Who = { ...A_SNP, did: I.device.A_SNP_K2, sub: I.user.Sari };
const BIMA_K1: Who = { ...A_SNP, did: I.device.A_SNP_K1, sub: I.user.Bima };
const JOKO: Who = {
  tid: I.tenant.A,
  oid: I.outlet.A_KMG,
  did: I.device.A_KMG_K1,
  sub: I.user.Joko,
};
const DEWI: Who = {
  tid: I.tenant.B,
  oid: I.outlet.B_SNP,
  did: I.deviceB.B_SNP_K1,
  sub: I.userB.Dewi,
};

type OrderWire = z.input<typeof CreateCashOrderResponseSchema>;
const reqA = E1_ORDER.requestA_SNP;
const reqB = E1_ORDER.requestB_SNP;

const call = async (w: Who, url: string, payload: object, key?: string) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: 'POST',
      url,
      payload,
      headers: {
        authorization: `Bearer ${(await tokens.signAccess({ ...w, ver: 1 })).token}`,
        ...(key === undefined ? {} : { 'idempotency-key': key }),
      },
    });
const order = (w: Who, body: object, key: string = uuidv7()) =>
  call(w, '/api/pos/orders', body, key);
const err = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json());

/** Bentuk fixture dengan ID & waktu buatan server dari respons nyata. */
const expectFixture = (res: OrderWire, fx: OrderWire, createdAt: string) => {
  expect(res).toEqual({
    order: {
      ...fx.order,
      id: res.order.id,
      payment: { ...fx.order.payment, id: res.order.payment.id },
      createdAt,
    },
  });
};

/** Jumlah baris yang boleh berubah oleh POST /pos/orders (semua tenant, admin melewati RLS). */
const counts = async () =>
  (
    await admin.query<Record<string, number>>(`select
      (select count(*) from pos."order")::int as orders,
      (select count(*) from pos.order_line)::int as lines,
      (select count(*) from pos.payment)::int as payments,
      (select count(*) from platform.outbox_event where type like 'Order%')::int as events,
      (select count(*) from platform.idempotency_record)::int as keys,
      (select sum(last_receipt_seq) from device.device)::int as seqs`)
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
  for (const w of [SARI_K1, JOKO, DEWI]) {
    const opened = await call(w, '/api/shifts/open', { id: uuidv7() });
    if (opened.statusCode !== 201) throw new Error(`buka shift gagal: ${opened.body}`);
  }
  clock.t = new Date('2026-12-02T01:05:00Z');
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('AC1 create-cash-order.totals', () => {
  let first: { body: string; key: string; json: OrderWire };

  it('A·SNP Sari K1: 201 = E1_ORDER.responseA_SNP (SNP-K1-0001, ditagih 80.500, kembali 19.500)', async () => {
    const key = I.idempotencyKey;
    const res = await order(SARI_K1, reqA, key);
    expect(res.statusCode).toBe(201);
    expect(res.headers[IDEMPOTENT_REPLAYED_HEADER.toLowerCase()]).toBeUndefined();
    const json = res.json<OrderWire>();
    expectFixture(json, E1_ORDER.responseA_SNP, '2026-12-02T01:05:00.000Z');
    first = { body: res.body, key, json };

    const id = json.order.id;
    const { rows: ev } = await admin.query<{
      type: string;
      payload: unknown;
      outlet_id: string;
      xmin: string;
    }>(
      `select type, payload, outlet_id, xmin::text from platform.outbox_event
        where payload->>'orderId' = $1 order by type`,
      [id],
    );
    expect(ev.map((e) => e.type)).toEqual(['OrderPaid', 'OrderSubmitted']);
    expect(OrderPaidV1Schema.parse(ev[0]?.payload)).toEqual({
      orderId: id,
      outletId: I.outlet.A_SNP,
      shiftId: expect.any(String) as string,
      businessDate: '2026-12-02',
      grandTotal: 80_500n,
      taxTotal: 7_350n,
      serviceCharge: 3_500n,
      rounding: -350n,
      payments: [{ kind: 'cash', amount: 80_500n }],
    });
    const sub = OrderSubmittedV1Schema.parse(ev[1]?.payload);
    expect(sub.lines.map((l) => [l.variantId, l.qty])).toEqual([
      [I.catalogA.medium, 1],
      [I.catalogA.large, 1],
    ]);
    // Order, baris, payment, nomor nota, event, rekaman idempotensi: satu transaksi (xid pembuat sama).
    const { rows } = await admin.query<{ x: string }>(
      `select xmin::text as x from pos."order" where id = $1
       union select xmin::text from pos.order_line where order_id = $1
       union select xmin::text from pos.payment where order_id = $1
       union select xmin::text from platform.idempotency_record where key = $2
       union select xmin::text from device.device where id = $3`,
      [id, key, I.device.A_SNP_K1],
    );
    expect(rows).toEqual([{ x: ev[0]?.xmin }]);
    expect(ev.every((e) => e.outlet_id === I.outlet.A_SNP && e.xmin === ev[0]?.xmin)).toBe(true);

    const { rows: db } = await admin.query<Record<string, unknown>>(
      `select o.status, o.channel, o.device_id, o.cashier_user_id, o.sc_bp, o.cash_rounding_unit,
              o.tax_settings_version, o.grand_total, o.rounding_total, o.paid_total,
              p.shift_id, p.amount, p.tendered, p.change_amount, p.status as pay_status, p.received_by
         from pos."order" o join pos.payment p on p.order_id = o.id where o.id = $1`,
      [id],
    );
    expect(db).toEqual([
      {
        status: 'paid',
        channel: 'pos',
        device_id: I.device.A_SNP_K1,
        cashier_user_id: I.user.Sari,
        sc_bp: 500,
        cash_rounding_unit: 500,
        tax_settings_version: 1,
        grand_total: '80500',
        rounding_total: '-350',
        paid_total: '80500',
        shift_id: (ev[0]?.payload as { shiftId: string }).shiftId,
        amount: '80500',
        tendered: '100000',
        change_amount: '19500',
        pay_status: 'succeeded',
        received_by: I.user.Sari,
      },
    ]);
  });

  it('kunci sama dikirim ulang → 1 order, body byte-identik, header Idempotent-Replayed: true', async () => {
    const before = await counts();
    clock.t = new Date('2026-12-02T01:06:00Z');
    const res = await order(SARI_K1, reqA, first.key);
    expect(res.statusCode).toBe(201);
    expect(res.headers[IDEMPOTENT_REPLAYED_HEADER.toLowerCase()]).toBe('true');
    expect(res.body).toBe(first.body);
    expect(await counts()).toEqual(before);
  });

  it.each([
    [
      'A·KMG Joko (default) → 77.000 pas',
      JOKO,
      { ...reqA, payment: { kind: 'cash', tendered: 77_000 } },
      { receiptNo: 'KMG-K1-0001', grandTotal: 77_000, tax: 7_000, change: 0 },
    ],
    [
      'B·SNP Dewi (include) → 89.000, PB1 8.091',
      DEWI,
      reqB,
      { receiptNo: 'SNP-K1-0001', grandTotal: 89_000, tax: 8_091, change: 11_000 },
    ],
  ])('%s', async (_n, who, body, want) => {
    const res = await order(who, body);
    expect(res.statusCode).toBe(201);
    const o = res.json<OrderWire>().order;
    expect(o).toMatchObject({
      receiptNo: want.receiptNo,
      receiptSeq: 1,
      businessDate: '2026-12-02',
    });
    expect(o.totals).toMatchObject({
      grandTotal: want.grandTotal,
      tax: want.tax,
      paid: want.grandTotal,
    });
    expect(o.payment.change).toBe(want.change);
    if (who === DEWI) expectFixture(res.json(), E1_ORDER.responseB_SNP, o.createdAt);
  });

  it('nomor nota naik per perangkat; paralel → urut unik; setelah 9999 → SNP-K1-10000', async () => {
    const [r1, r2] = await Promise.all([order(SARI_K1, reqA), order(SARI_K1, reqA)]);
    const nos = [r1, r2].map((r) => r.json<OrderWire>().order.receiptNo).sort();
    expect(nos).toEqual(['SNP-K1-0002', 'SNP-K1-0003']);
    await admin.query(`update device.device set last_receipt_seq = 9999 where id = $1`, [
      I.device.A_SNP_K1,
    ]);
    const res = await order(SARI_K1, reqA);
    expect(res.json<OrderWire>().order).toMatchObject({
      receiptNo: 'SNP-K1-10000',
      receiptSeq: 10_000,
    });
  });
});

describe('AC2 create-cash-order.rejections', () => {
  it.each([
    ['K2 tanpa shift open', 409, 'NO_OPEN_SHIFT', SARI_K2, reqA],
    [
      'tunai < ditagih',
      422,
      'INSUFFICIENT_TENDER',
      SARI_K1,
      { ...reqA, payment: { kind: 'cash', tendered: 80_499 } },
    ],
    ['Bima (barista)', 403, 'FORBIDDEN', BIMA_K1, reqA],
    [
      'body berisi unitPrice (strict)',
      400,
      'VALIDATION',
      SARI_K1,
      { ...reqA, lines: [{ ...reqA.lines[0], unitPrice: 1 }] },
    ],
    ['tenantId di body (strict)', 400, 'VALIDATION', SARI_K1, { ...reqA, tenantId: I.tenant.B }],
  ] as const)(
    '%s → %i %s, tanpa order/baris/payment/event/rekaman idempotensi/urut nota',
    async (_n, status, code, who, body) => {
      const before = await counts();
      const res = await order(who, body);
      expect(res.statusCode).toBe(status);
      expect(err(res).code).toBe(code);
      expect(await counts()).toEqual(before);
    },
  );

  it('INSUFFICIENT_TENDER membawa details.payable = ditagih setelah pembulatan (80.500)', async () => {
    const res = await order(SARI_K1, { ...reqA, payment: { kind: 'cash', tendered: 80_000 } });
    expect(res.json()).toEqual({
      code: 'INSUFFICIENT_TENDER',
      message: 'Uang tunai kurang',
      details: { payable: 80_500 },
    });
  });

  it('metode Tunai outlet dinonaktifkan → 422 PAYMENT_METHOD_INACTIVE {kind: cash}, tanpa tulisan', async () => {
    const deactivate = (active: boolean) =>
      admin.query(`update pos.outlet_payment_method set is_active = $2 where id = $1`, [
        I.paymentMethod.A_KMG,
        active,
      ]);
    await deactivate(false);
    try {
      const before = await counts();
      const res = await order(JOKO, { ...reqA, payment: { kind: 'cash', tendered: 77_000 } });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({
        code: 'PAYMENT_METHOD_INACTIVE',
        message: 'Metode bayar tunai tidak aktif',
        details: { kind: 'cash' },
      });
      expect(await counts()).toEqual(before);
    } finally {
      await deactivate(true);
    }
  });

  it('tanpa header Idempotency-Key → 400 IDEMPOTENCY_KEY_INVALID, tanpa tulisan', async () => {
    const before = await counts();
    const res = await call(SARI_K1, '/api/pos/orders', reqA);
    expect(res.statusCode).toBe(400);
    expect(err(res).code).toBe('IDEMPOTENCY_KEY_INVALID');
    expect(await counts()).toEqual(before);
  });
});

describe('AC3 create-cash-order.tenant-isolation', () => {
  it('perangkat B memesan variantId milik A → 422 VARIANT_NOT_FOUND tanpa data A', async () => {
    const before = await counts();
    const res = await order(DEWI, { ...reqB, lines: [{ variantId: I.catalogA.medium, qty: 1 }] });
    expect(res.statusCode).toBe(422);
    expect(err(res)).toMatchObject({
      code: 'VARIANT_NOT_FOUND',
      details: { variantIds: [I.catalogA.medium] },
    });
    expect(res.body).not.toContain('Aren');
    expect(await counts()).toEqual(before);
  });

  it('A dan B sama-sama punya SNP-K1-0001; withTenant(B) membaca order A → 0 baris', async () => {
    const { rows } = await admin.query<{ tenant_id: string; id: string }>(
      `select tenant_id, id from pos."order" where receipt_no = 'SNP-K1-0001' order by tenant_id`,
    );
    expect(rows.map((r) => r.tenant_id)).toEqual([I.tenant.A, I.tenant.B]);
    const orderA = rows[0]?.id ?? '';
    const viaB = await h.tenantDb.withTenant(forSeed(I.tenant.B), async (tx) => {
      const r = await tx.execute<{ n: number }>(sql`select
        (select count(*) from pos."order" where id = ${orderA})::int
        + (select count(*) from pos.order_line where order_id = ${orderA})::int
        + (select count(*) from pos.payment where order_id = ${orderA})::int as n`);
      return r.rows[0]?.n;
    });
    expect(viaB).toBe(0);
    const viaA = await h.tenantDb.withTenant(forSeed(I.tenant.A), async (tx) => {
      const r = await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from pos."order" where id = ${orderA}`,
      );
      return r.rows[0]?.n;
    });
    expect(viaA).toBe(1);
  });

  it('kunci idempotensi milik A dipakai B → diproses sebagai order B (kunci per tenant), bukan replay A', async () => {
    const res = await order(DEWI, reqB, I.idempotencyKey);
    expect(res.statusCode).toBe(201);
    expect(res.headers[IDEMPOTENT_REPLAYED_HEADER.toLowerCase()]).toBeUndefined();
    expect(res.json<OrderWire>().order.receiptNo).toBe('SNP-K1-0002');
    expect(res.body).not.toContain(I.outlet.A_SNP);
  });
});

describe('AC4 create-cash-order.catalog-guard', () => {
  it('varian diarsipkan setelah katalog diunduh → 422 VARIANT_NOT_FOUND {variantIds}', async () => {
    await admin.query(`update catalog.variant set status = 'archived' where id = $1`, [
      I.catalogA.large,
    ]);
    try {
      const before = await counts();
      const res = await order(SARI_K1, reqA);
      expect(res.statusCode).toBe(422);
      expect(err(res)).toMatchObject({
        code: 'VARIANT_NOT_FOUND',
        details: { variantIds: [I.catalogA.large] },
      });
      expect(await counts()).toEqual(before);
    } finally {
      await admin.query(`update catalog.variant set status = 'active' where id = $1`, [
        I.catalogA.large,
      ]);
    }
  });

  it.each([0, 1000])('qty %i → 400 VALIDATION', async (qty) => {
    const res = await order(SARI_K1, { ...reqA, lines: [{ variantId: I.catalogA.medium, qty }] });
    expect(res.statusCode).toBe(400);
    expect(err(res).code).toBe('VALIDATION');
  });

  it('karakter kontrol (NUL/ESC-POS/C0/DEL/C1) & baris baru di label order → 400 VALIDATION tanpa log galat (QA-POS006-01)', async () => {
    const before = await counts();
    const errSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const NUL = String.fromCharCode(0x00);
    const BEL = String.fromCharCode(0x07);
    const BS = String.fromCharCode(0x08);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);

    try {
      for (const label of [
        `Meja${NUL}1`,
        NUL,
        `Meja${ESC}p\x01\x19\xfa`,
        `Meja${GS}V\x01`,
        `${ESC}@Meja 1`,
        `A${BEL}${BS}${DEL}B`,
        'A\u009b31mB',
        'Tab\tMeja',
        'Meja\nPalsu',
        'Meja\rFake',
        'Meja\u2028X',
        'Meja\u2029X',
        'Meja\u0085X',
      ]) {
        const res = await order(SARI_K1, { ...reqA, label });
        expect([label, res.statusCode, err(res).code]).toEqual([label, 400, 'VALIDATION']);
        expect(res.body).not.toContain(NUL);
      }
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
    expect(await counts()).toEqual(before);
  });
});
