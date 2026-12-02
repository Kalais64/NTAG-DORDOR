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
