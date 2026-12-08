import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  jsonb,
  pgSchema,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { at, idColumn, tenantIdColumn, timestamps } from '../db/columns.js';

// Schema `platform` (ERD §3 platform, §4). RLS/FORCE/policy/GRANT: drizzle/0001_rls_grants.sql.
export const platformSchema = pgSchema('platform');

export const tenantStatus = platformSchema.enum('tenant_status', [
  'trial',
  'active',
  'suspended',
  'closed',
]);

/**
 * Allowlist tanpa `tenant_id`. `code` hanya label, tidak pernah memberi akses. Bentuk kanonik huruf besar
 * (`TENANT_CODE_PATTERN` di kontrak, dicek CHECK) sehingga UNIQUE biasa sudah tanpa beda huruf besar/kecil;
 * bentrok kode ditangkap `ON CONFLICT DO NOTHING` di fungsi provisioning (PLATFORM-004).
 */
export const tenant = platformSchema.table(
  'tenant',
  {
    id: idColumn(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: tenantStatus('status').notNull().default('trial'),
    ...timestamps(),
  },
  (t) => [
    unique('tenant_code_uq').on(t.code),
    check('tenant_code_ck', sql`${t.code} ~ '^[A-Z0-9]{2,12}$'`),
    // UUID nol = sentinel audit `tenant.resolve` tidak ditemukan (CORE_IAM-004): tidak pernah tenant sungguhan.
    check('tenant_id_not_nil_ck', sql`${t.id} <> '00000000-0000-0000-0000-000000000000'`),
  ],
);

export const subscriptionStatus = platformSchema.enum('subscription_status', [
  'trial',
  'active',
  'past_due',
  'cancelled',
]);

/** Riwayat langganan; satu baris tidak `cancelled` per tenant. Ditulis fungsi provisioning (`sys_fn`). */
export const subscription = platformSchema.table(
  'subscription',
  {
    id: idColumn(),
    tenantId: tenantIdColumn().references(() => tenant.id),
    status: subscriptionStatus('status').notNull().default('trial'),
    outletQuota: integer('outlet_quota').notNull().default(1),
    startedAt: at('started_at').notNull().defaultNow(),
    endedAt: at('ended_at'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('subscription_current_uq')
      .on(t.tenantId)
      .where(sql`${t.status} <> 'cancelled'`),
    check('subscription_outlet_quota_ck', sql`${t.outletQuota} >= 1`),
  ],
);

/** Allowlist tanpa `tenant_id`; satu baris per kunci (ERD §5), dibaca semua tenant. */
export const platformSetting = platformSchema.table('platform_setting', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedBy: text('updated_by'),
  ...timestamps(),
});

export const idempotencyStatus = platformSchema.enum('idempotency_status', [
  'in_progress',
  'completed',
]);

export const idempotencyRecord = platformSchema.table(
  'idempotency_record',
  {
    id: idColumn(),
    tenantId: tenantIdColumn().references(() => tenant.id),
    key: uuid('key').notNull(),
    scope: text('scope').notNull(),
    requestHash: text('request_hash').notNull(),
    status: idempotencyStatus('status').notNull().default('in_progress'),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body'),
    expiresAt: at('expires_at').notNull(),
    ...timestamps(),
  },
  (t) => [unique('idempotency_record_tenant_key_uq').on(t.tenantId, t.key)],
);
