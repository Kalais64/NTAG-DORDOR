import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { at, idColumn, rupiah, tenantIdColumn, timestamps } from '../../../platform/db/columns.js';

// Schema `catalog` (ERD §3 core-catalog, §4). FK dalam modul komposit (tenant_id, id); `outlet_id` milik
// core-iam hanya ID. RLS/GRANT: drizzle/0003_catalog_pos_shift_rls.sql, modifier & price_snapshot: 0028.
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

// ── CORE_CATALOG-003 · modifier (ERD §4 baris catalog.modifier_*; BR-02-3). Tidak pernah dihapus (BR-02-5).
export const modifierGroup = catalogSchema.table(
  'modifier_group',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    /** Kunci upsert impor CSV (BR-02-13), unik per tenant. */
    code: text('code').notNull(),
    name: text('name').notNull(),
    minSelect: integer('min_select').notNull().default(0),
    maxSelect: integer('max_select').notNull().default(1),
    /** Add-on berulang (setelan per grup, Katalog setelan ERD §5). */
    maxQtyPerOption: integer('max_qty_per_option').notNull().default(1),
    sortOrder: integer('sort_order').notNull().default(0),
    status: catalogStatus('status').notNull().default('active'),
    ...timestamps(),
  },
  (t) => [
    unique('modifier_group_tenant_id_uq').on(t.tenantId, t.id),
    unique('modifier_group_tenant_code_uq').on(t.tenantId, t.code),
    check('modifier_group_code_ck', sql`char_length(${t.code}) between 1 and 40`),
    check('modifier_group_name_ck', sql`char_length(${t.name}) between 1 and 80`),
    check(
      'modifier_group_select_ck',
      sql`${t.minSelect} >= 0 and ${t.maxSelect} >= 1 and ${t.minSelect} <= ${t.maxSelect}`,
    ),
    check(
      'modifier_group_max_qty_ck',
      sql`${t.maxQtyPerOption} between 1 and 10 and ${t.maxQtyPerOption} <= ${t.maxSelect}`,
    ),
  ],
);

export const modifierOption = catalogSchema.table(
  'modifier_option',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    groupId: uuid('group_id').notNull(),
    /** Kunci upsert impor CSV, unik per (tenant, grup). */
    code: text('code').notNull(),
    name: text('name').notNull(),
    priceDelta: rupiah('price_delta')
      .notNull()
      .default(sql`0`),
    isDefault: boolean('is_default').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    status: catalogStatus('status').notNull().default('active'),
    ...timestamps(),
  },
  (t) => [
    unique('modifier_option_tenant_id_uq').on(t.tenantId, t.id),
    unique('modifier_option_group_code_uq').on(t.tenantId, t.groupId, t.code),
    foreignKey({
      name: 'modifier_option_group_fk',
      columns: [t.tenantId, t.groupId],
      foreignColumns: [modifierGroup.tenantId, modifierGroup.id],
    }),
    check('modifier_option_code_ck', sql`char_length(${t.code}) between 1 and 40`),
    check('modifier_option_name_ck', sql`char_length(${t.name}) between 1 and 80`),
    check('modifier_option_price_delta_ck', sql`${t.priceDelta} between 0 and 999999999999`),
    check(
      'modifier_option_archived_default_ck',
      sql`not (${t.status} = 'archived' and ${t.isDefault})`,
    ),
  ],
);

/** Tautan produk–grup (berlaku untuk semua varian produk); melepas = `archived`, upsert pada unik mengaktifkan lagi. */
export const productModifierGroup = catalogSchema.table(
  'product_modifier_group',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    productId: uuid('product_id').notNull(),
    groupId: uuid('group_id').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    status: catalogStatus('status').notNull().default('active'),
    ...timestamps(),
  },
  (t) => [
    unique('product_modifier_group_uq').on(t.tenantId, t.productId, t.groupId),
    index('product_modifier_group_group_idx').on(t.tenantId, t.groupId),
    foreignKey({
      name: 'product_modifier_group_product_fk',
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }),
    foreignKey({
      name: 'product_modifier_group_group_fk',
      columns: [t.tenantId, t.groupId],
      foreignColumns: [modifierGroup.tenantId, modifierGroup.id],
    }),
  ],
);

/**
 * Riwayat harga versi katalog yang digantikan (ADR-003 #2/#6), append-only: `app` hanya SELECT/INSERT.
 * Ditulis `bumpVersionOnce` di transaksi yang menaikkan `catalog_version`; dibaca `pricesAt` (CORE_CATALOG-002).
 */
export const priceSnapshot = catalogSchema.table(
  'price_snapshot',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    catalogVersion: integer('catalog_version').notNull(),
    /** Bentuk wire `PriceSnapshotPrices` (Rupiah = integer JSON). */
    prices: jsonb('prices').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('price_snapshot_version_uq').on(t.tenantId, t.outletId, t.catalogVersion),
    check('price_snapshot_version_ck', sql`${t.catalogVersion} >= 1`),
  ],
);
