import { sql } from 'drizzle-orm';
import { boolean, check, jsonb, text, unique, uuid } from 'drizzle-orm/pg-core';

import { idColumn, tenantIdColumn, timestamps } from '../db/columns.js';
import { platformSchema, tenant } from '../tenancy/schema.js';

/**
 * Aktivasi modul OPSIONAL per outlet (PLATFORM-009, ERD §4). Tidak ada baris = nonaktif; modul inti tanpa baris.
 * `app` SELECT/INSERT/UPDATE tanpa DELETE (riwayat di audit); penulisnya hanya PLATFORM-010. `outlet_id` tanpa FK
 * (tabel `iam.outlet` milik core-iam; platform tidak bergantung pada modul).
 */
export const outletModule = platformSchema.table(
  'outlet_module',
  {
    id: idColumn(),
    tenantId: tenantIdColumn().references(() => tenant.id),
    outletId: uuid('outlet_id').notNull(),
    module: text('module').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    config: jsonb('config').notNull().default({}),
    ...timestamps(),
  },
  (t) => [
    unique('outlet_module_outlet_module_uq').on(t.tenantId, t.outletId, t.module),
    check('outlet_module_optional_ck', sql`${t.module} ~ '^MOD_[A-Z_]+$'`),
  ],
);
