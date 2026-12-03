import { timestamp, uuid } from 'drizzle-orm/pg-core';

import { uuidv7 } from './uuidv7.js';

// Kolom baku ERD §1: `id` UUIDv7, `tenant_id`, `created_at`, `updated_at` (Waktu = timestamptz).
export const idColumn = () =>
  uuid('id')
    .primaryKey()
    .$defaultFn(() => uuidv7());
export const tenantIdColumn = () => uuid('tenant_id').notNull();
export const at = (name: string) => timestamp(name, { withTimezone: true });
export const timestamps = () => ({
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
});
