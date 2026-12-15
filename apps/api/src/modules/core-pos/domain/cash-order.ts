// Harga order tunai (CORE_POS-002): fungsi murni tanpa I/O. Pajak/SC/pembulatan = domain bersama di contracts
// (`computeOrderTotals` + `applyCashRounding`, BR-04-3/4); di sini hanya pemetaan baris jual → total nota → kolom.
import { PricingInputSchema, applyCashRounding, computeOrderTotals } from '@seduhin/contracts';
import type { OrderTotals, PricedLine, Rupiah, TaxSettingsSnapshot } from '@seduhin/contracts';

/** Satu baris jual: harga & `taxable` diambil server dari katalog (klien tidak pernah mengirim harga). */
export interface SaleLine {
  lineNo: number;
  /** Harga unit efektif = harga varian + `modifiersTotal` (CORE_POS-007). */
  unitPrice: Rupiah;
  /** Qty utuh 1–999 (kontrak request). */
  qty: number;
  taxable: boolean;
}

export interface CashOrderPricing {
  lines: PricedLine[];
  totals: OrderTotals;
  tendered: Rupiah;
  change: Rupiah;
}

/** Uang tunai kurang dari yang ditagih (setelah pembulatan tunai). */
export class InsufficientTenderError extends Error {
  override readonly name = 'InsufficientTenderError';
  constructor(readonly payable: Rupiah) {
    super(`Uang tunai kurang dari ${String(payable)}`);
  }
}

/** `expectedTotal` klien ≠ total yang ditagih server (harga katalog/setelan pajak berubah), CORE_POS-007. */
export class PriceChangedError extends Error {
  override readonly name = 'PriceChangedError';
  constructor(readonly payable: Rupiah) {
    super(`Total berubah menjadi ${String(payable)}`);
  }
}

/** Nilai melewati RUPIAH_MAX (mis. 999 × harga sangat besar) atau masukan pajak tidak sah. */
export class OrderAmountError extends Error {
  override readonly name = 'OrderAmountError';
}

/**
 * Total nota tunai: `computeOrderTotals` (tanpa diskon di E1) → `applyCashRounding(total, 'cash')`.
 * `grandTotal` = `paid` = yang ditagih; kembalian = tunai − ditagih. `expectedTotal` (opsional) ≠ ditagih →
 * `PriceChangedError`, diperiksa sebelum kecukupan tunai (CORE_POS-007).
 */
export function priceCashOrder(
  lines: readonly SaleLine[],
  snapshot: TaxSettingsSnapshot,
  tendered: Rupiah,
  expectedTotal?: Rupiah,
): CashOrderPricing {
  const settings = {
    priceIncludesTax: snapshot.priceIncludesTax,
    taxBp: snapshot.taxBp,
    scBp: snapshot.scBp,
    scBase: snapshot.scBase,
    taxOnServiceCharge: snapshot.taxOnServiceCharge,
    cashRoundingMode: snapshot.cashRoundingMode,
    cashRoundingUnit: snapshot.cashRoundingUnit,
  };
  const input = PricingInputSchema.safeParse({
    lines: lines.map((l) => ({
      lineNo: l.lineNo,
      unitPrice: l.unitPrice,
      qty: String(l.qty),
      taxable: l.taxable,
      itemDiscount: 0n,
    })),
    orderDiscount: 0n,
    settings,
  });
  if (!input.success) throw new OrderAmountError(input.error.issues[0]?.message ?? 'pricing');
  let result;
  try {
    result = computeOrderTotals(input.data);
  } catch (err) {
    if (err instanceof RangeError) throw new OrderAmountError(err.message);
    throw err;
  }
  const { rounding, payable } = applyCashRounding(result.total, settings, 'cash');
  // Pembayaran Rp0 tidak dicatat (`payment.amount > 0`); order gratis penuh di luar scope E1.
  if (payable === 0n) throw new OrderAmountError('TOTAL_ZERO');
  if (expectedTotal !== undefined && expectedTotal !== payable)
    throw new PriceChangedError(payable);
  if (tendered < payable) throw new InsufficientTenderError(payable);
  return {
    lines: result.lines,
    totals: {
      gross: result.grossTotal,
      discount: result.discountTotal,
      net: result.netTotal,
      taxableNet: result.taxableNetTotal,
      serviceCharge: result.serviceCharge,
      tax: result.taxTotal,
      rounding,
      grandTotal: payable,
      paid: payable,
    },
    tendered,
    change: tendered - payable,
  };
}
