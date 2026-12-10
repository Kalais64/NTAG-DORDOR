import { z } from 'zod';

import { PRICING_ERROR as E } from './pricing/errors.js';

/** Setelan pajak & SC per outlet (`pos.outlet_tax_settings`, BR-01-7, BR-04-3/4). */
export const OutletTaxSettingsSchema = z.strictObject({
  priceIncludesTax: z.boolean(),
  /** Tarif PB1 dalam basis poin: 0–1000 (0–10%, UU 1/2022). */
  taxBp: z
    .int({ error: E.TAX_BP_OUT_OF_RANGE })
    .min(0, { error: E.TAX_BP_OUT_OF_RANGE })
    .max(1000, { error: E.TAX_BP_OUT_OF_RANGE }),
  /** Tarif service charge dalam basis poin: 0–10000 (0–100%). */
  scBp: z
    .int({ error: E.SC_BP_OUT_OF_RANGE })
    .min(0, { error: E.SC_BP_OUT_OF_RANGE })
    .max(10_000, { error: E.SC_BP_OUT_OF_RANGE }),
  scBase: z.enum(['after_discount', 'before_discount']),
  taxOnServiceCharge: z.boolean(),
  cashRoundingMode: z.enum(['none', 'down']),
  cashRoundingUnit: z.literal([100, 500, 1000], { error: E.CASH_ROUNDING_UNIT_INVALID }),
});

export type OutletTaxSettings = z.output<typeof OutletTaxSettingsSchema>;

/** Default outlet baru (ERD §5, BR-01-7). Dibekukan agar tidak bisa diubah pemakai. Objeknya datar. */
export const DEFAULT_OUTLET_TAX_SETTINGS: Readonly<OutletTaxSettings> = Object.freeze({
  priceIncludesTax: false,
  taxBp: 1000,
  scBp: 0,
  scBase: 'after_discount',
  taxOnServiceCharge: true,
  cashRoundingMode: 'none',
  cashRoundingUnit: 100,
});

// CORE_POS-005 · Bearer backoffice · izin per outlet dari path (CORE_IAM-010). Isi = SELURUH setelan (bukan patch).

/** Setelan + versi kunci optimistik (`outlet_tax_settings.version`). */
export const TaxSettingsStateSchema = z.object({
  settings: OutletTaxSettingsSchema,
  version: z.int().positive(),
});

/** `GET /outlets/{outletId}/tax-settings` · izin `iam.outlet.settings.view`. `canEdit` = memegang `pos.settings.manage`. */
export const TaxSettingsResponseSchema = z.object({
  ...TaxSettingsStateSchema.shape,
  canEdit: z.boolean(),
});

/**
 * `PUT /outlets/{outletId}/tax-settings` · izin `pos.settings.manage`. `version` = versi yang sedang dilihat; berbeda
 * dengan yang tersimpan → 409 `VERSION_CONFLICT` (`TaxSettingsConflictSchema`). Isi sama → 200 tanpa menaikkan versi.
 */
export const UpdateTaxSettingsRequestSchema = z.strictObject({
  settings: OutletTaxSettingsSchema,
  version: z.int().positive(),
});
export const UpdateTaxSettingsResponseSchema = TaxSettingsStateSchema;

/** Body 409 `VERSION_CONFLICT` PUT pajak: `details.current` = setelan + versi tersimpan saat ini. */
export const TaxSettingsConflictSchema = z.object({
  code: z.literal('VERSION_CONFLICT'),
  message: z.string(),
  details: z.object({ current: TaxSettingsStateSchema }),
});

export type TaxSettingsState = z.output<typeof TaxSettingsStateSchema>;
export type TaxSettingsResponse = z.output<typeof TaxSettingsResponseSchema>;
export type UpdateTaxSettingsRequest = z.output<typeof UpdateTaxSettingsRequestSchema>;
export type UpdateTaxSettingsResponse = z.output<typeof UpdateTaxSettingsResponseSchema>;
