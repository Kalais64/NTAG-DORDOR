// Harness CORE_POS-004: outlet dibuat lewat facade CoreIam.createOutlet (event `OutletCreated@1` asli di outbox) dan
// handler setelan bawaan asli (`core-pos.outlet-defaults`, `core-shift.outlet-defaults`) diikat seperti worker.
import type pg from 'pg';

import { PosOutletDefaultsHandler } from '../src/modules/core-pos/application/outlet-defaults.handler.js';
import { CoreIam } from '../src/modules/core-iam/index.js';
import { ShiftOutletDefaultsHandler } from '../src/modules/core-shift/application/outlet-defaults.handler.js';
import { outboxHandlerMetaOf } from '../src/platform/jobs/outbox-handler.js';
import type { BoundOutboxHandler, OutboxHandlerFn } from '../src/platform/jobs/outbox-handler.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { TenantDb } from '../src/platform/tenancy/with-tenant.js';

/** Ikat method `handle` ber-`@OutboxHandler` seperti `discoverOutboxHandlers`. */
function bind(instance: object): BoundOutboxHandler {
  const meta = outboxHandlerMetaOf(Object.getPrototypeOf(instance) as object, 'handle');
  const fn = (instance as Record<string, unknown>).handle;
  if (!meta || typeof fn !== 'function') throw new Error('handle tanpa @OutboxHandler');
  return { meta, handle: (fn as OutboxHandlerFn).bind(instance) };
}
export const POS_DEFAULTS = bind(new PosOutletDefaultsHandler());
export const SHIFT_DEFAULTS = bind(new ShiftOutletDefaultsHandler());
export const HANDLERS = [POS_DEFAULTS, SHIFT_DEFAULTS];

/** Outlet baru lewat facade (audit + outbox `OutletCreated@1`); kembalian = id outlet + id event. */
export async function createOutletWithEvent(
  db: TenantDb,
  admin: pg.Client,
  tenantId: string,
  code: string,
): Promise<{ outletId: string; eventId: string }> {
  const res = await db.withTenant(forSeed(tenantId), (tx) =>
    CoreIam.createOutlet(tx, {
      code,
      name: `Kopi ${code}`,
      timezone: 'Asia/Jakarta',
      dayCutoff: '04:00',
    }),
  );
  if (!res.ok) throw new Error(`createOutlet gagal: ${res.code}`);
  const { rows } = await admin.query<{ id: string }>(
    `select id from platform.outbox_event where type = 'OutletCreated' and outlet_id = $1`,
    [res.outletId],
  );
  const eventId = rows[0]?.id;
  if (!eventId) throw new Error('event OutletCreated tidak ada');
  return { outletId: res.outletId, eventId };
}

/** Setelan outlet (admin, melewati RLS): pajak, metode bayar (urut kode), setelan shift, processed_event. */
export async function outletSettings(admin: pg.Client, outletId: string, eventId?: string) {
  const q = async <T>(text: string, params: unknown[]) =>
    (await admin.query(text, params)).rows as T[];
  return {
    tax: await q<Record<string, unknown>>(
      `select tenant_id, price_includes_tax, tax_bp, sc_bp, sc_base, tax_on_service_charge, cash_rounding_mode,
              cash_rounding_unit, version from pos.outlet_tax_settings where outlet_id = $1`,
      [outletId],
    ),
    methods: await q<Record<string, unknown>>(
      `select tenant_id, code, kind, label, is_active, requires_reference from pos.outlet_payment_method
        where outlet_id = $1 order by code`,
      [outletId],
    ),
    shift: await q<Record<string, unknown>>(
      `select tenant_id, default_opening_float, cash_variance_tolerance, cash_out_approval_limit, blind_close,
              day_auto_close_delay_minutes from shift.outlet_shift_settings where outlet_id = $1`,
      [outletId],
    ),
    processed: eventId
      ? await q<{ handler: string; tenant_id: string }>(
          `select handler, tenant_id from platform.processed_event where event_id = $1 order by handler`,
          [eventId],
        )
      : [],
  };
}
