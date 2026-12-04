import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  pgSchema,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { idColumn, rupiah, tenantIdColumn, timestamps } from '../../../platform/db/columns.js';

// Schema `catalog` (ERD §3 core-catalog, §4). FK dalam modul komposit (tenant_id, id); `outlet_id` milik
// core-iam hanya ID. RLS/GRANT: drizzle/0003_catalog_pos_shift_rls.sql.
export const catalogSchema = pgSchema('catalog');

export const catalogStatus = catalogSchema.enum('item_status', ['active', 'archived']);

export const category = catalogSchema.table(
  'category',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    status: catalogStatus('status').notNull().default('active'),
    ...timestamps(),
  },
  (t) => [unique('category_tenant_id_uq').on(t.tenantId, t.id)],
);

export const product = catalogSchema.table(
  'product',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    categoryId: uuid('category_id').notNull(),
    name: text('name').notNull(),
    taxable: boolean('taxable').notNull().default(true),
    requiresPreparation: boolean('requires_preparation').notNull().default(true),
    status: catalogStatus('status').notNull().default('active'),
    ...timestamps(),
  },
  (t) => [
    unique('product_tenant_id_uq').on(t.tenantId, t.id),
    foreignKey({
      name: 'product_category_fk',
      columns: [t.tenantId, t.categoryId],
      foreignColumns: [category.tenantId, category.id],
    }),
  ],
);

export const variant = catalogSchema.table(
  'variant',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    productId: uuid('product_id').notNull(),
    /** Kunci stabil impor CSV (BR-02-13), unik per tenant. */
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    basePrice: rupiah('base_price').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    status: catalogStatus('status').notNull().default('active'),
    ...timestamps(),
  },
  (t) => [
    unique('variant_tenant_id_uq').on(t.tenantId, t.id),
    unique('variant_tenant_sku_uq').on(t.tenantId, t.sku),
    foreignKey({
      name: 'variant_product_fk',
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }),
    check('variant_sku_ck', sql`char_length(${t.sku}) between 1 and 40`),
    check('variant_base_price_ck', sql`${t.basePrice} between 0 and 999999999999`),
  ],
);

/** Baris dibuat lazy (upsert) oleh core-catalog saat katalog outlet berubah; kunci snapshot POS offline. */
export const catalogVersion = catalogSchema.table(
  'catalog_version',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    version: integer('version').notNull().default(1),
    ...timestamps(),
  },
  (t) => [
    unique('catalog_version_outlet_uq').on(t.tenantId, t.outletId),
    check('catalog_version_ck', sql`${t.version} >= 1`),
  ],
);
