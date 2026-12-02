// Pajak/SC adalah satu fungsi murni bersama server & POS (ARCHITECTURE §7); core-pos hanya mengekspor ulang.
export {
  applyCashRounding,
  computeOrderTotals,
  DEFAULT_OUTLET_TAX_SETTINGS,
  OutletTaxSettingsSchema,
  PRICING_ERROR,
  PricingInputSchema,
  PricingResultSchema,
  type CashRoundingResult,
  type OutletTaxSettings,
  type PricingInput,
  type PricingResult,
  type TenderKind,
} from '@seduhin/contracts';
