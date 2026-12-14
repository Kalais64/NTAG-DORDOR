import { z } from 'zod';

// CORE_CATALOG-003 · event katalog. Dipancarkan `CoreCatalog.bumpVersionOnce` satu per outlet tenant (BR-02-11);
// POS menarik snapshot katalog baru (BP-02.S7), jadi belum ada modul pendengar.

/** Alasan kenaikan versi katalog: `modifier_change` (CORE_CATALOG-003), `csv_import` (CORE_CATALOG-002). */
export const CATALOG_CHANGE_REASONS = ['modifier_change', 'csv_import'] as const;
export const CatalogChangeReasonSchema = z.enum(CATALOG_CHANGE_REASONS);

export const CATALOG_CHANGED = { type: 'CatalogChanged', version: 1 } as const;
export const CatalogChangedV1Schema = z.object({
  outletId: z.uuid(),
  reason: CatalogChangeReasonSchema,
});

export type CatalogChangeReason = z.output<typeof CatalogChangeReasonSchema>;
export type CatalogChangedV1 = z.output<typeof CatalogChangedV1Schema>;
