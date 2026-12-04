import { index, jsonb, text, uuid } from 'drizzle-orm/pg-core';

import { at, idColumn, tenantIdColumn, timestamps } from '../db/columns.js';
import { platformSchema } from '../tenancy/schema.js';

export const auditResult = platformSchema.enum('audit_result', ['ok', 'rejected']);

/** Append-only (role `app`: SELECT + INSERT saja). `tenant_id` tanpa FK (ERD §4: provisioning ditolak). */
export const auditLog = platformSchema.table(
  'audit_log',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id'),
    actorUserId: uuid('actor_user_id'),
    actorDeviceId: uuid('actor_device_id'),
    actorLabel: text('actor_label'),
    action: text('action').notNull(),
    result: auditResult('result').notNull().default('ok'),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    reason: text('reason'),
    approvedBy: uuid('approved_by'),
    occurredAt: at('occurred_at').notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [
    index('audit_log_tenant_occurred_idx').on(t.tenantId, t.occurredAt),
    // Rate-limit fungsi SECURITY DEFINER per action (ADR-002 Adendum 1): hitung audit 1 jam terakhir.
    index('audit_log_action_occurred_idx').on(t.action, t.occurredAt),
  ],
);
