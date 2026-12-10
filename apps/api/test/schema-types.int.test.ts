// AC4 PLATFORM-002: tipe uang/kuantitas dari katalog Postgres + constraint unik bisnis (diuji dengan insert nyata).
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import { A, FIXTURES, insertRow, sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const EXCLUDED_SCHEMAS = ['pg_catalog', 'information_schema', 'pg_toast', 'drizzle', 'pgboss'];
/** Kolom uang wajib (ERD §4). Pola nama di bawah menangkap kolom uang baru. */
const MONEY = {
  'catalog.variant': ['base_price'],
  'catalog.modifier_option': ['price_delta'],
  'pos.order': [
    'gross_total',
    'discount_total',
    'net_total',
    'taxable_net_total',
    'service_charge',
    'tax_total',
    'rounding_total',
    'grand_total',
    'paid_total',
  ],
  'pos.order_line': [
    'unit_price',
    'modifiers_total',
    'gross_amount',
    'discount_amount',
    'net_amount',
  ],
  'pos.payment': ['amount', 'tendered', 'change_amount'],
  'shift.outlet_shift_settings': [
    'default_opening_float',
    'cash_variance_tolerance',
    'cash_out_approval_limit',
  ],
  'shift.shift': ['opening_float', 'counted_cash', 'expected_cash', 'variance'],
};
const MONEY_NAME =
  '(_total|_price|_amount|^amount|_float|_cash|^variance|^tendered|_charge|_limit)$';

let h: Harness;
let admin: pg.Client;

interface Col {
  fqn: string;
  col: string;
  type: string;
  precision: number | null;
  scale: number | null;
}
async function columns(): Promise<Col[]> {
  const { rows } = await admin.query<Col>(
    `select table_schema || '.' || table_name as fqn, column_name as col, data_type as type,
            numeric_precision as precision, numeric_scale as scale
       from information_schema.columns
      where table_schema <> all($1::text[]) and table_schema !~ '^pg_' order by 1, 2`,
    [EXCLUDED_SCHEMAS],
  );
  return rows;
}

const asA = <T>(fn: (tx: Tx) => Promise<T>) => h.tenantDb.withTenant(forSeed(A.tenant), fn);
const make = (table: string, n: number, over: Record<string, unknown>) => {
  const f = FIXTURES[table];
  if (!f) throw new Error(`fixture ${table}`);
  return { ...f(A, n), ...over };
};

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

describe('AC4 tipe kolom (schema-types)', () => {
  it('tidak ada kolom real/double precision di schema modul mana pun', async () => {
    const cols = await columns();
    expect(cols.length).toBeGreaterThan(100);
    expect(cols.filter((c) => ['real', 'double precision'].includes(c.type))).toEqual([]);
  });

  it('kolom uang (daftar ERD + pola nama) bertipe bigint', async () => {
    const cols = await columns();
    const listed = Object.entries(MONEY).flatMap(([fqn, names]) =>
      names.map((col) => ({ fqn, col })),
    );
    for (const { fqn, col } of listed)
      expect({ fqn, col, type: cols.find((c) => c.fqn === fqn && c.col === col)?.type }).toEqual({
        fqn,
        col,
        type: 'bigint',
      });
    const byName = cols.filter(
      // boolean `tax_on_service_charge` cocok pola `_charge`, bukan uang.
      (c) => new RegExp(MONEY_NAME).test(c.col) && !['bigint', 'boolean'].includes(c.type),
    );
    expect(byName).toEqual([]);
  });

  it('kuantitas numeric(14,4)', async () => {
    const qty = (await columns()).filter((c) => /(^|_)qty$/.test(c.col));
    expect(qty.map((c) => c.fqn)).toContain('pos.order_line');
    for (const c of qty) expect(c).toEqual({ ...c, type: 'numeric', precision: 14, scale: 4 });
  });
});

describe('AC4 constraint unik (schema-types)', () => {
  it('(outlet, business_date) unik', async () => {
    const date = '2026-12-05';
    await asA((tx) =>
      insertRow(tx, 'shift.business_day', make('shift.business_day', 5, { business_date: date })),
    );
    const dup = asA((tx) =>
      insertRow(tx, 'shift.business_day', make('shift.business_day', 6, { business_date: date })),
    );
    expect(await sqlState(dup)).toBe('23505');
    const otherOutlet = asA((tx) =>
      insertRow(
        tx,
        'shift.business_day',
        make('shift.business_day', 7, { business_date: date, outlet_id: uuidv7() }),
      ),
    );
    expect(await sqlState(otherOutlet)).toBeUndefined();
  });

  it('satu shift open per perangkat; shift closed tidak menghalangi', async () => {
    const device = uuidv7();
    const open = (n: number, over: Record<string, unknown> = {}) =>
      asA((tx) =>
        insertRow(tx, 'shift.shift', make('shift.shift', n, { device_id: device, ...over })),
      );
    await open(10);
    expect(await sqlState(open(11))).toBe('23505');
    expect(await sqlState(open(12, { device_id: uuidv7() }))).toBeUndefined();
    await asA((tx) =>
      tx.execute(
        sql`update shift.shift set status = 'closed', closed_at = now() where device_id = ${device}`,
      ),
    );
    expect(await sqlState(open(13))).toBeUndefined();
    // Tumpang tindih dari sinkron offline: diterima bila diberi flag `shift_overlap` (review M1).
    expect(await sqlState(open(14, { flags: '{shift_overlap}' }))).toBeUndefined();
    expect(await sqlState(open(15))).toBe('23505');
  });

  it('order channel pos wajib punya device_id dan cashier_user_id; channel lain boleh kosong', async () => {
    const order = (n: number, over: Record<string, unknown>) =>
      asA((tx) => insertRow(tx, 'pos.order', make('pos.order', n, over)));
    expect(await sqlState(order(40, { device_id: null }))).toBe('23514');
    expect(await sqlState(order(41, { cashier_user_id: null }))).toBe('23514');
    expect(
      await sqlState(order(42, { channel: 'qr', device_id: null, cashier_user_id: null })),
    ).toBeUndefined();
  });

  it('shift wajib satu outlet dengan business_day-nya (FK 3 kolom)', async () => {
    const cross = asA((tx) =>
      insertRow(tx, 'shift.shift', make('shift.shift', 60, { outlet_id: uuidv7() })),
    );
    expect(await sqlState(cross)).toBe('23503');
    const same = asA((tx) => insertRow(tx, 'shift.shift', make('shift.shift', 61, {})));
    expect(await sqlState(same)).toBeUndefined();
  });

  it('order_line/payment wajib satu outlet dengan order dan metode bayar (FK 3 kolom)', async () => {
    const otherOutlet = uuidv7();
    const line = asA((tx) =>
      insertRow(tx, 'pos.order_line', make('pos.order_line', 50, { outlet_id: otherOutlet })),
    );
    expect(await sqlState(line)).toBe('23503');
    const pay = asA((tx) =>
      insertRow(tx, 'pos.payment', make('pos.payment', 51, { outlet_id: otherOutlet })),
    );
    expect(await sqlState(pay)).toBe('23503');
    // Order di outlet lain + metode bayar outlet seed: ditolak karena metode bayar beda outlet.
    const orderId = uuidv7();
    await asA((tx) =>
      insertRow(tx, 'pos.order', make('pos.order', 52, { id: orderId, outlet_id: otherOutlet })),
    );
    const crossMethod = asA((tx) =>
      insertRow(
        tx,
        'pos.payment',
        make('pos.payment', 53, { outlet_id: otherOutlet, order_id: orderId }),
      ),
    );
    expect(await sqlState(crossMethod)).toBe('23503');
    const ok = asA((tx) => insertRow(tx, 'pos.payment', make('pos.payment', 54, {})));
    expect(await sqlState(ok)).toBeUndefined();
  });

  it('receipt_no unik per outlet, boleh sama di outlet lain', async () => {
    const order = (n: number, over: Record<string, unknown>) =>
      asA((tx) => insertRow(tx, 'pos.order', make('pos.order', n, over)));
    await order(20, { receipt_no: 'SNP-K1-0099' });
    expect(await sqlState(order(21, { receipt_no: 'SNP-K1-0099' }))).toBe('23505');
    expect(
      await sqlState(order(22, { receipt_no: 'SNP-K1-0099', outlet_id: uuidv7() })),
    ).toBeUndefined();
  });

  it('check: harga varian ≥0, qty >0, pembulatan ≤0, nilai pajak dalam rentang', async () => {
    const bad: [string, number, Record<string, unknown>][] = [
      ['catalog.variant', 30, { base_price: -1 }],
      // CORE_CATALOG-003: batas modifier (BR-02-3) juga di DB.
      ['catalog.modifier_group', 40, { min_select: 2, max_select: 1 }],
      ['catalog.modifier_group', 41, { max_select: 0 }],
      ['catalog.modifier_group', 42, { max_select: 20, max_qty_per_option: 11 }],
      ['catalog.modifier_group', 43, { max_select: 2, max_qty_per_option: 3 }],
      ['catalog.modifier_option', 44, { price_delta: -1 }],
      ['catalog.modifier_option', 45, { status: 'archived', is_default: true }],
      ['catalog.price_snapshot', 0, {}],
      ['pos.order_line', 31, { qty: '0' }],
      ['pos.order', 32, { rounding_total: 1 }],
      ['pos.order', 33, { gross_total: -1 }],
      ['pos.payment', 34, { amount: 0 }],
      ['pos.outlet_tax_settings', 35, { tax_bp: 1001 }],
      ['pos.outlet_tax_settings', 36, { cash_rounding_unit: 250 }],
      ['shift.outlet_shift_settings', 37, { day_auto_close_delay_minutes: 361 }],
    ];
    for (const [table, n, over] of bad)
      expect({
        table,
        over,
        state: await sqlState(asA((tx) => insertRow(tx, table, make(table, n, over)))),
      }).toEqual({ table, over, state: '23514' });
  });
});
