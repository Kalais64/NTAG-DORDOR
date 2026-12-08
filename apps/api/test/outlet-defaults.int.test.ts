// CORE_POS-004 AC1–AC3: `OutletCreated@1` → setelan bawaan outlet oleh handler core-pos + core-shift asli.
// AC1 lewat relay `sys_relay` + worker pg-boss asli; AC2/AC3 lewat `runOutboxJob` (pembungkus worker yang sama).
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runOutboxJob } from '../src/platform/jobs/run-job.js';
import {
  HANDLERS,
  POS_DEFAULTS,
  SHIFT_DEFAULTS,
  createOutletWithEvent,
  outletSettings,
} from './outlet-defaults-support.js';
import { makeTenant } from './outlet-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';
import { startRelay, startWorker, waitFor } from './worker-support.js';

let h: Harness;
let admin: pg.Client;
let A: string;
let B: string;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  A = await makeTenant(admin, 'KOTA', { quota: 5 });
  B = await makeTenant(admin, 'SINAR', { quota: 5 });
});
afterAll(async () => {
  await h.stop();
});

const TAX = {
  price_includes_tax: false,
  tax_bp: 1000,
  sc_bp: 0,
  sc_base: 'after_discount',
  tax_on_service_charge: true,
  cash_rounding_mode: 'none',
  cash_rounding_unit: 100,
  version: 1,
};
const SHIFT = {
  default_opening_float: '0',
  cash_variance_tolerance: '10000',
  cash_out_approval_limit: '100000',
  blind_close: true,
  day_auto_close_delay_minutes: 60,
};
const method = (code: string, kind: string, label: string, active: boolean, ref: boolean) => ({
  code,
  kind,
  label,
  is_active: active,
  requires_reference: ref,
});
const METHODS = [
  method('cash', 'cash', 'Tunai', true, false),
  method('edc', 'edc', 'EDC', true, true),
  method('gofood', 'aggregator', 'GoFood', false, true),
  method('grabfood', 'aggregator', 'GrabFood', false, true),
  method('qris_static', 'qris_static', 'QRIS', true, true),
  method('shopeefood', 'aggregator', 'ShopeeFood', false, true),
];
const withTenant = <T extends object>(rows: T[], tenant: string) =>
  rows.map((r) => ({ tenant_id: tenant, ...r }));
const runAll = (eventId: string, tenantId: string) =>
  Promise.all(HANDLERS.map((x) => runOutboxJob(h.tenantDb, x, { eventId, tenantId })));

describe('outlet-defaults.handlers (AC1)', () => {
  it('OutletCreated KMG tenant A lewat relay + worker → pajak default v1, 6 metode, setelan shift, 2 processed_event', async () => {
    const { host, registry } = await startWorker(h, HANDLERS);
    const relay = await startRelay(h, registry);
    try {
      const { outletId, eventId } = await createOutletWithEvent(h.tenantDb, admin, A, 'KMG');
      await relay.publish();
      const s = await waitFor(
        () => outletSettings(admin, outletId, eventId),
        // Kueri terpisah = snapshot berbeda: tunggu semua efek, bukan hanya processed_event.
        (x) => x.processed.length === 2 && x.tax.length === 1 && x.shift.length === 1,
      );
      expect(s.tax).toEqual(withTenant([TAX], A));
      expect(s.methods).toEqual(withTenant(METHODS, A));
      expect(s.shift).toEqual(withTenant([SHIFT], A));
      expect(s.processed).toEqual([
        { handler: 'core-pos.outlet-defaults', tenant_id: A },
        { handler: 'core-shift.outlet-defaults', tenant_id: A },
      ]);
    } finally {
      await relay.stop();
      await host.onApplicationShutdown();
    }
  });
});

describe('outlet-defaults.idempotent (AC2)', () => {
  it('job dikirim ulang → duplicate; processed_event dihapus lalu dijalankan lagi → tanpa baris ganda, ubahan Owner tetap', async () => {
    const { outletId, eventId } = await createOutletWithEvent(h.tenantDb, admin, A, 'BLK');
    expect(await runAll(eventId, A)).toEqual(['done', 'done']);
    expect(await runAll(eventId, A)).toEqual(['duplicate', 'duplicate']);

    // Owner mengubah setelan (G1-5/G1-5b kelak): PB1 0%, EDC dinonaktifkan + label lain, toleransi Rp5.000.
    await admin.query(
      `update pos.outlet_tax_settings set tax_bp = 0, version = 2 where outlet_id = $1`,
      [outletId],
    );
    await admin.query(
      `update pos.outlet_payment_method set label = 'EDC BCA', is_active = false where outlet_id = $1 and code = 'edc'`,
      [outletId],
    );
    await admin.query(
      `update shift.outlet_shift_settings set cash_variance_tolerance = 5000 where outlet_id = $1`,
      [outletId],
    );
    await admin.query(`delete from platform.processed_event where event_id = $1`, [eventId]);
    expect(await runAll(eventId, A)).toEqual(['done', 'done']);

    const s = await outletSettings(admin, outletId, eventId);
    expect(s.tax).toEqual(withTenant([{ ...TAX, tax_bp: 0, version: 2 }], A));
    expect(s.methods).toHaveLength(6);
    expect(s.methods.find((m) => m.code === 'edc')).toMatchObject({
      label: 'EDC BCA',
      is_active: false,
    });
    expect(s.shift).toEqual(withTenant([{ ...SHIFT, cash_variance_tolerance: '5000' }], A));
    expect(s.processed).toHaveLength(2);
  });
});

describe('outlet-defaults.tenant-isolation (AC3)', () => {
  it('kode outlet sama di A dan B: tiap handler hanya menulis tenant event-nya; job palsu tenantId B → 0 baris', async () => {
    const a = await createOutletWithEvent(h.tenantDb, admin, A, 'SNP');
    const b = await createOutletWithEvent(h.tenantDb, admin, B, 'SNP');

    // Job palsu: event milik A dengan tenantId B → tidak terbaca lewat RLS B, galat permanen, tanpa efek.
    for (const x of HANDLERS)
      await expect(
        runOutboxJob(h.tenantDb, x, { eventId: a.eventId, tenantId: B }),
      ).rejects.toThrow(/tidak terbaca lewat RLS/);
    const none = await outletSettings(admin, a.outletId, a.eventId);
    expect([none.tax, none.methods, none.shift, none.processed]).toEqual([[], [], [], []]);

    expect(await runAll(a.eventId, A)).toEqual(['done', 'done']);
    const sa = await outletSettings(admin, a.outletId, a.eventId);
    const sb = await outletSettings(admin, b.outletId, b.eventId);
    expect(sa.methods).toEqual(withTenant(METHODS, A));
    expect([sa.tax.length, sa.shift.length]).toEqual([1, 1]);
    expect([sb.tax, sb.methods, sb.shift, sb.processed]).toEqual([[], [], [], []]); // outlet B tak tersentuh

    expect(await runAll(b.eventId, B)).toEqual(['done', 'done']);
    const sb2 = await outletSettings(admin, b.outletId, b.eventId);
    expect(sb2.methods).toEqual(withTenant(METHODS, B));
    expect(sb2.tax).toEqual(withTenant([TAX], B));
    expect(sb2.shift).toEqual(withTenant([SHIFT], B));
    expect((await outletSettings(admin, a.outletId)).methods).toEqual(withTenant(METHODS, A));
  });

  it('outlet event ≠ outlet payload → galat permanen, tanpa efek', async () => {
    const { outletId, eventId } = await createOutletWithEvent(h.tenantDb, admin, A, 'PSR');
    await admin.query(`update platform.outbox_event set outlet_id = null where id = $1`, [eventId]);
    for (const x of [POS_DEFAULTS, SHIFT_DEFAULTS])
      await expect(runOutboxJob(h.tenantDb, x, { eventId, tenantId: A })).rejects.toThrow(
        /outlet event/,
      );
    const s = await outletSettings(admin, outletId, eventId);
    expect([s.tax, s.methods, s.shift, s.processed]).toEqual([[], [], [], []]);
  });
});
