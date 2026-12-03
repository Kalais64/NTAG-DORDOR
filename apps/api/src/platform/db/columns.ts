import { bigint, numeric, timestamp, uuid } from 'drizzle-orm/pg-core';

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

/** `Rupiah` (ERD §1): bigint rupiah utuh, dibaca sebagai `bigint` JS. */
export const rupiah = (name: string) => bigint(name, { mode: 'bigint' });
/** `Qty` (ERD §1): numeric(14,4), dibaca sebagai string desimal (tanpa float). */
export const qty = (name: string) => numeric(name, { precision: 14, scale: 4 });
