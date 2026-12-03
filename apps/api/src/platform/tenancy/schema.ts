import { integer, jsonb, pgSchema, text, unique, uuid } from 'drizzle-orm/pg-core';

import { at, idColumn, tenantIdColumn, timestamps } from '../db/columns.js';

// Schema `platform` (ERD §3 platform, §4). RLS/FORCE/policy/GRANT: drizzle/0001_rls_grants.sql.
export const platformSchema = pgSchema('platform');

export const tenantStatus = platformSchema.enum('tenant_status', [
  'trial',
  'active',
  'suspended',
  'closed',
]);

/** Allowlist tanpa `tenant_id`. `code` hanya label, tidak pernah memberi akses. */
export const tenant = platformSchema.table('tenant', {
  id: idColumn(),
  code: text('code').notNull().unique('tenant_code_uq'),
  name: text('name').notNull(),
  status: tenantStatus('status').notNull().default('trial'),
  ...timestamps(),
});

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
