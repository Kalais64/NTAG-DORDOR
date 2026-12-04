import { sql } from 'drizzle-orm';
import { bigint, index, integer, jsonb, text, uuid } from 'drizzle-orm/pg-core';

import { at, idColumn, tenantIdColumn, timestamps } from '../db/columns.js';
import { platformSchema, tenant } from '../tenancy/schema.js';

/** Diambil relay (`sys_relay`) saat publish, bukan saat insert: urutan `seq` = urutan terbit (ADR-001 §4–5). */
export const outboxEventSeq = platformSchema.sequence('outbox_event_seq');

/** `pending` = `seq` kosong; `published` = `seq` + `published_at` terisi. `id` = kunci idempotensi handler. */
export const outboxEvent = platformSchema.table(
  'outbox_event',
  {
    id: idColumn(),
    tenantId: tenantIdColumn().references(() => tenant.id),
    outletId: uuid('outlet_id'),
    type: text('type').notNull(),
    version: integer('version').notNull(),
    payload: jsonb('payload').notNull(),
    occurredAt: at('occurred_at').notNull().defaultNow(),
    publishedAt: at('published_at'),
    seq: bigint('seq', { mode: 'bigint' }).unique('outbox_event_seq_uq'),
    ...timestamps(),
  },
  (t) => [
    index('outbox_event_pending_idx')
      .on(t.occurredAt)
      .where(sql`${t.seq} is null`),
    index('outbox_event_stream_idx').on(t.tenantId, t.outletId, t.seq),
  ],
);
