import { text, unique, uuid } from 'drizzle-orm/pg-core';

import { at, idColumn, tenantIdColumn, timestamps } from '../db/columns.js';
import { platformSchema, tenant } from '../tenancy/schema.js';

/** `skipped_module_inactive` dipakai PLATFORM-009 (handler modul opsional di outlet nonaktif). */
export const processedEventOutcome = platformSchema.enum('processed_event_outcome', [
  'done',
  'skipped_module_inactive',
]);

/**
 * Penanda handler idempoten (ADR-001 §4, PLATFORM-007): ditulis sekali di transaksi handler. `event_id` = id
 * `outbox_event` tanpa FK (ERD §4). `app` hanya SELECT/INSERT (drizzle/0010_processed_event_rls.sql).
 */
export const processedEvent = platformSchema.table(
  'processed_event',
  {
    id: idColumn(),
    tenantId: tenantIdColumn().references(() => tenant.id),
    eventId: uuid('event_id').notNull(),
    handler: text('handler').notNull(),
    outcome: processedEventOutcome('outcome').notNull().default('done'),
    processedAt: at('processed_at').notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [unique('processed_event_event_handler_uq').on(t.eventId, t.handler)],
);
