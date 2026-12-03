import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  integer,
  jsonb,
  pgSchema,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { at, idColumn, rupiah, tenantIdColumn, timestamps } from '../../../platform/db/columns.js';

// Schema `shift` (ERD §3 core-shift, §4). Level outlet; `outlet_id`, `device_id`, ID user disimpan tanpa FK.
// business_day dan shift: `app` tanpa DELETE.
export const shiftSchema = pgSchema('shift');

export const businessDayStatus = shiftSchema.enum('business_day_status', [
  'open',
  'close_pending',
  'closed',
]);
export const shiftStatus = shiftSchema.enum('shift_status', ['open', 'closed']);
export const shiftFlag = shiftSchema.enum('shift_flag', ['shift_overlap']);

/** Satu per outlet; default ERD §5. */
export const outletShiftSettings = shiftSchema.table(
  'outlet_shift_settings',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    defaultOpeningFloat: rupiah('default_opening_float')
      .notNull()
      .default(sql`0`),
    cashVarianceTolerance: rupiah('cash_variance_tolerance')
      .notNull()
      .default(sql`10000`),
    cashOutApprovalLimit: rupiah('cash_out_approval_limit')
      .notNull()
      .default(sql`100000`),
    blindClose: boolean('blind_close').notNull().default(true),
    dayAutoCloseDelayMinutes: integer('day_auto_close_delay_minutes').notNull().default(60),
    ...timestamps(),
  },
  (t) => [
    unique('outlet_shift_settings_outlet_uq').on(t.tenantId, t.outletId),
    check(
      'outlet_shift_settings_ck',
      sql`least(${t.defaultOpeningFloat}, ${t.cashVarianceTolerance}, ${t.cashOutApprovalLimit}) >= 0
          and ${t.dayAutoCloseDelayMinutes} between 0 and 360`,
    ),
  ],
);

/** Hanya dibuat server; unik (outlet, business_date). */
export const businessDay = shiftSchema.table(
  'business_day',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    businessDate: date('business_date').notNull(),
    status: businessDayStatus('status').notNull().default('open'),
    closedBy: uuid('closed_by'),
    closedAt: at('closed_at'),
    ...timestamps(),
  },
  (t) => [
    // (tenant, outlet, id): FK shift memaksa shift satu outlet dengan hari usahanya.
    unique('business_day_outlet_id_uq').on(t.tenantId, t.outletId, t.id),
    unique('business_day_outlet_date_uq').on(t.tenantId, t.outletId, t.businessDate),
  ],
);

export const shift = shiftSchema.table(
  'shift',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    deviceId: uuid('device_id').notNull(),
    businessDayId: uuid('business_day_id').notNull(),
    openedBy: uuid('opened_by').notNull(),
    openedAt: at('opened_at').notNull(),
    openingFloat: rupiah('opening_float').notNull(),
    openedOffline: boolean('opened_offline').notNull().default(false),
    flags: shiftFlag('flags')
      .array()
      .notNull()
      .default(sql`'{}'`),
    status: shiftStatus('status').notNull().default('open'),
    closedBy: uuid('closed_by'),
    closedAt: at('closed_at'),
    countedCash: rupiah('counted_cash'),
    countedDenominations: jsonb('counted_denominations'),
    expectedCash: rupiah('expected_cash'),
    variance: rupiah('variance'),
    varianceReason: text('variance_reason'),
    varianceApprovedBy: uuid('variance_approved_by'),
    forceClosed: boolean('force_closed').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    // Satu shift `open` per perangkat (BR-03-1); shift tumpang tindih dari sinkron offline diterima dengan
    // flag `shift_overlap` (ERD §3 core-shift) sehingga tidak dihitung.
    uniqueIndex('shift_one_open_per_device_uq')
      .on(t.tenantId, t.deviceId)
      .where(sql`${t.status} = 'open' and not ('shift_overlap' = any(${t.flags}))`),
    foreignKey({
      name: 'shift_business_day_fk',
      columns: [t.tenantId, t.outletId, t.businessDayId],
      foreignColumns: [businessDay.tenantId, businessDay.outletId, businessDay.id],
    }),
    check(
      'shift_money_ck',
      sql`${t.openingFloat} >= 0 and coalesce(${t.countedCash}, 0) >= 0 and coalesce(${t.expectedCash}, 0) >= 0`,
    ),
  ],
);
