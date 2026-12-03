import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  pgSchema,
  text,
  time,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { at, idColumn, tenantIdColumn, timestamps } from '../../../platform/db/columns.js';

// Schema `iam` (ERD §3 core-iam, §4). Relasi dalam modul memakai FK komposit (tenant_id, id): FK dicek tanpa RLS,
// jadi FK tunggal ke `id` saja akan membolehkan baris tenant A menunjuk baris tenant B.
export const iamSchema = pgSchema('iam');

export const outletStatus = iamSchema.enum('outlet_status', [
  'setup',
  'active',
  'temporarily_closed',
  'closed',
]);
export const outletTimezone = iamSchema.enum('outlet_timezone', [
  'Asia/Jakarta',
  'Asia/Makassar',
  'Asia/Jayapura',
]);
export const userStatus = iamSchema.enum('user_status', ['active', 'disabled']);

export const outlet = iamSchema.table(
  'outlet',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    timezone: outletTimezone('timezone').notNull().default('Asia/Jakarta'),
    dayCutoff: time('day_cutoff').notNull().default('04:00'),
    npwpd: text('npwpd'),
    receiptHeader: text('receipt_header').notNull().default(''),
    receiptFooter: text('receipt_footer').notNull().default(''),
    status: outletStatus('status').notNull().default('setup'),
    firstPosPairedAt: at('first_pos_paired_at'),
    ...timestamps(),
  },
  (t) => [
    unique('outlet_tenant_id_uq').on(t.tenantId, t.id),
    unique('outlet_tenant_code_uq').on(t.tenantId, t.code),
    check('outlet_code_ck', sql`${t.code} ~ '^[A-Z]{2,6}$'`),
    check('outlet_day_cutoff_ck', sql`${t.dayCutoff} between '00:00' and '12:00'`),
  ],
);

export const user = iamSchema.table(
  'user',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    accountId: uuid('account_id'),
    displayName: text('display_name').notNull(),
    pinHash: text('pin_hash'),
    pinFailedCount: integer('pin_failed_count').notNull().default(0),
    pinLockedUntil: at('pin_locked_until'),
    status: userStatus('status').notNull().default('active'),
    ...timestamps(),
  },
  (t) => [unique('user_tenant_id_uq').on(t.tenantId, t.id)],
);

export const role = iamSchema.table(
  'role',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    isSystem: boolean('is_system').notNull().default(false),
    manualDiscountLimitBp: integer('manual_discount_limit_bp').notNull().default(0),
    defaultsVersion: integer('defaults_version').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    unique('role_tenant_id_uq').on(t.tenantId, t.id),
    unique('role_tenant_code_uq').on(t.tenantId, t.code),
    check('role_discount_bp_ck', sql`${t.manualDiscountLimitBp} between 0 and 10000`),
  ],
);

export const rolePermission = iamSchema.table(
  'role_permission',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    roleId: uuid('role_id').notNull(),
    permission: text('permission').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('role_permission_uq').on(t.tenantId, t.roleId, t.permission),
    foreignKey({
      name: 'role_permission_role_fk',
      columns: [t.tenantId, t.roleId],
      foreignColumns: [role.tenantId, role.id],
    }).onDelete('cascade'),
  ],
);

/** `outlet_id` kosong = semua outlet; unik (user, outlet) `NULLS NOT DISTINCT`. */
export const userOutletRole = iamSchema.table(
  'user_outlet_role',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    userId: uuid('user_id').notNull(),
    roleId: uuid('role_id').notNull(),
    outletId: uuid('outlet_id'),
    ...timestamps(),
  },
  (t) => [
    unique('user_outlet_role_uq').on(t.tenantId, t.userId, t.outletId).nullsNotDistinct(),
    foreignKey({
      name: 'user_outlet_role_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [user.tenantId, user.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'user_outlet_role_role_fk',
      columns: [t.tenantId, t.roleId],
      foreignColumns: [role.tenantId, role.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'user_outlet_role_outlet_fk',
      columns: [t.tenantId, t.outletId],
      foreignColumns: [outlet.tenantId, outlet.id],
    }).onDelete('cascade'),
  ],
);
