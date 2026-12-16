import { z } from 'zod';

import { RupiahCodec } from '../common/rupiah.js';
import { OutletTaxSettingsSchema } from '../pos/tax-settings.js';
import { PosModifierGroupSchema } from './modifier-selection.js';

export * from './csv.js';
export * from './events.js';
export * from './modifier.js';
export * from './modifier-selection.js';

// CORE_CATALOG-001 · `GET /pos/catalog` (Bearer PIN, outlet dari token). Hanya item `active`, urut server.

/**
 * Setelan pajak outlet + `version` (`outlet_tax_settings.version`, disalin ke order).
 * Skema RESPONS: `z.object` (strip), bukan strict, agar klien lama tidak gagal decode saat server menambah
 * field setelan baru. Input pricing tetap memakai `OutletTaxSettingsSchema` yang strict.
 */
export const TaxSettingsSnapshotSchema = z.object({
  ...OutletTaxSettingsSchema.shape,
  version: z.int().positive(),
});

export const PosCategorySchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  sortOrder: z.int(),
});

export const PosVariantSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  price: RupiahCodec,
  isDefault: z.boolean(),
});

export const PosProductSchema = z.object({
  id: z.uuid(),
  categoryId: z.uuid(),
  name: z.string().min(1),
  /** Kena PB1. */
  taxable: z.boolean(),
  variants: z.array(PosVariantSchema).min(1),
  /** CORE_CATALOG-004: grup aktif produk (berlaku untuk semua varian), urut tampil; tanpa grup = `[]`. */
  modifierGroups: z.array(PosModifierGroupSchema),
});

export const PosCatalogResponseSchema = z.object({
  categories: z.array(PosCategorySchema),
  products: z.array(PosProductSchema),
  taxSettings: TaxSettingsSnapshotSchema,
  /** CORE_POS-007: `catalog_version` outlet (default 1) saat menu dibaca; pembanding 409 `PRICE_CHANGED`. */
  catalogVersion: z.int().positive(),
});

export type TaxSettingsSnapshot = z.output<typeof TaxSettingsSnapshotSchema>;
export type PosCategory = z.output<typeof PosCategorySchema>;
export type PosVariant = z.output<typeof PosVariantSchema>;
export type PosProduct = z.output<typeof PosProductSchema>;
export type PosCatalogResponse = z.output<typeof PosCatalogResponseSchema>;
