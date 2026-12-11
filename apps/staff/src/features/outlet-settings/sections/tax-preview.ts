import {
  applyCashRounding,
  computeOrderTotals,
  type OutletTaxSettings,
  type Rupiah,
} from '@seduhin/contracts';

/** Keranjang contoh: satu menu kena PB1 seharga Rp100.000, tanpa diskon. */
export const SAMPLE_MENU: Rupiah = 100_000n;

/**
 * Contoh nota lokal (tanpa request) memakai domain pajak yang sama dengan server (CORE_POS-001). DPP PB1 = nilai menu
 * tanpa PB1 + SC yang kena PB1 (seluruh keranjang contoh kena PB1, jadi SC kena = SC). Server tetap sumber kebenaran.
 */
export function previewReceipt(settings: OutletTaxSettings) {
  const r = computeOrderTotals({
    lines: [{ lineNo: 1, unitPrice: SAMPLE_MENU, qty: '1', taxable: true, itemDiscount: 0n }],
    orderDiscount: 0n,
    settings,
  });
  const cash = applyCashRounding(r.total, settings, 'cash');
  const menuDpp = r.taxableNetTotal - (settings.priceIncludesTax ? r.taxMenu : 0n);
  return {
    menu: r.netTotal,
    dpp: menuDpp + (settings.taxOnServiceCharge ? r.serviceCharge : 0n),
    serviceCharge: r.serviceCharge,
    tax: r.taxTotal,
    total: r.total,
    rounding: cash.rounding,
    payable: cash.payable,
  };
}
