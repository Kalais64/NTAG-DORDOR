import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgSchema,
  text,
  time,
  unique,
  uniqueIndex,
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
    // CORE_IAM-009 (BR-09-1): jam tutup tertunda, berlaku mulai tanggal usaha `day_cutoff_next_from`; selalu berpasangan.
    dayCutoffNext: time('day_cutoff_next'),
    dayCutoffNextFrom: date('day_cutoff_next_from', { mode: 'string' }),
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
    check(
      'outlet_day_cutoff_next_ck',
      sql`(${t.dayCutoffNext} is null) = (${t.dayCutoffNextFrom} is null)
          and (${t.dayCutoffNext} is null or ${t.dayCutoffNext} between '00:00' and '12:00')`,
    ),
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
    // CORE_IAM-002: gagal beruntun (tidak direset kunci sementara) → blokir sampai dibuka `iam.pin.unlock`.
    pinConsecutiveFailures: integer('pin_consecutive_failures').notNull().default(0),
    pinBlockedAt: at('pin_blocked_at'),
    // ADR-003 #11: perangkat "dicuri" → wajib reset PIN; kembali false hanya lewat reset PIN (CORE_IAM-007).
    pinResetRequired: boolean('pin_reset_required').notNull().default(false),
    status: userStatus('status').notNull().default('active'),
    ...timestamps(),
  },
  (t) => [
    unique('user_tenant_id_uq').on(t.tenantId, t.id),
    // CORE_IAM-007: nama tampilan unik tanpa beda huruf besar/kecil di antara staf aktif (daftar nama di POS).
    uniqueIndex('user_active_name_uq')
      .on(t.tenantId, sql`lower(${t.displayName})`)
      .where(sql`${t.status} = 'active'`),
    check(
      'user_pin_failures_ck',
      sql`${t.pinFailedCount} >= 0 and ${t.pinConsecutiveFailures} >= 0`,
    ),
  ],
);

/**
 * Throttle login PIN per perangkat (CORE_IAM-002, ERD §3): jendela tetap `auth.pin_lock_minutes`, semua staf. Satu
 * upsert atomik per percobaan gagal. `device_id` = ID core-device tanpa FK (tanpa tepi core-iam → core-device).
 */
export const pinDeviceThrottle = iamSchema.table(
  'pin_device_throttle',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    deviceId: uuid('device_id').notNull(),
    windowStartedAt: at('window_started_at').notNull(),
    failedCount: integer('failed_count').notNull().default(0),
    blockedUntil: at('blocked_until'),
    ...timestamps(),
  },
  (t) => [
    unique('pin_device_throttle_device_uq').on(t.tenantId, t.deviceId),
    foreignKey({
      name: 'pin_device_throttle_outlet_fk',
      columns: [t.tenantId, t.outletId],
      foreignColumns: [outlet.tenantId, outlet.id],
    }).onDelete('cascade'),
    check('pin_device_throttle_count_ck', sql`${t.failedCount} >= 0`),
  ],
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

/**
 * Buku izin bawaan yang pernah diterapkan (CORE_IAM-002): append-only (`app` SELECT/INSERT), tanpa `updated_at`.
 * `syncSystemRoles` hanya menambah `role_permission` untuk baris yang baru tercatat, jadi izin dicabut tidak kembali.
 */
export const roleDefaultGrant = iamSchema.table(
  'role_default_grant',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    roleId: uuid('role_id').notNull(),
    permission: text('permission').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('role_default_grant_uq').on(t.tenantId, t.roleId, t.permission),
    foreignKey({
      name: 'role_default_grant_role_fk',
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

export const authSessionKind = iamSchema.enum('auth_session_kind', ['backoffice', 'pos_pin']);
export const authSessionStatus = iamSchema.enum('auth_session_status', [
  'active',
  'rotated',
  'revoked',
]);

/**
 * Satu baris per refresh token, satu `family_id` per login (PLATFORM-005, ERD §3); hanya SHA-256 (hex) token disimpan.
 * `device_id` tanpa FK (tabel core-device, tanpa FK lintas modul). Transisi status dijaga trigger (0008).
 */
export const authSession = iamSchema.table(
  'auth_session',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    userId: uuid('user_id').notNull(),
    deviceId: uuid('device_id'),
    kind: authSessionKind('kind').notNull(),
    // CORE_IAM-005: sesi backoffice terikat akun + `token_version` saat terbit (refresh ditolak bila berubah).
    accountId: uuid('account_id'),
    accountTokenVersion: integer('account_token_version'),
    familyId: uuid('family_id').notNull(),
    refreshTokenHash: text('refresh_token_hash').notNull(),
    status: authSessionStatus('status').notNull().default('active'),
    graceUsed: boolean('grace_used').notNull().default(false),
    rotatedAt: at('rotated_at'),
    expiresAt: at('expires_at').notNull(),
    familyExpiresAt: at('family_expires_at').notNull(),
    revokedAt: at('revoked_at'),
    ...timestamps(),
  },
  (t) => [
    unique('auth_session_refresh_token_hash_uq').on(t.refreshTokenHash),
    index('auth_session_family_idx').on(t.tenantId, t.familyId),
    index('auth_session_user_idx').on(t.tenantId, t.userId),
    index('auth_session_device_idx').on(t.tenantId, t.deviceId),
    foreignKey({
      name: 'auth_session_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [user.tenantId, user.id],
    }),
    check('auth_session_hash_ck', sql`${t.refreshTokenHash} ~ '^[0-9a-f]{64}$'`),
    check('auth_session_pos_device_ck', sql`${t.kind} <> 'pos_pin' or ${t.deviceId} is not null`),
    check(
      'auth_session_kind_account_ck',
      sql`case ${t.kind} when 'backoffice' then ${t.deviceId} is null and ${t.accountId} is not null and ${t.accountTokenVersion} is not null
        else ${t.accountId} is null and ${t.accountTokenVersion} is null end`,
    ),
    check(
      'auth_session_rotated_ck',
      sql`(${t.status} <> 'rotated' or ${t.rotatedAt} is not null) and (not ${t.graceUsed} or ${t.rotatedAt} is not null)`,
    ),
    check('auth_session_revoked_ck', sql`${t.status} <> 'revoked' or ${t.revokedAt} is not null`),
  ],
);
