import { isRupiahInRange, type Rupiah } from '../../common/rupiah.js';
import type { OutletTaxSettings } from '../tax-settings.js';
import { BP, lineGross, parseQty, roundHalfUp } from './arith.js';
import { PRICING_ERROR as E } from './errors.js';
import type {
  CashRoundingResult,
  PricedLine,
  PricingInput,
  PricingLineInput,
  PricingResult,
  TenderKind,
} from './schema.js';

interface Allocated extends PricedLine {
  taxable: boolean;
}

/**
 * Bruto & net per baris. Diskon order dialokasikan pro-rata ke net setelah diskon item: dibulatkan
 * ke bawah, sisa rupiah ke pecahan terbesar, seri → `lineNo` terkecil (BR-04-3).
 */
function allocate(lines: readonly PricingLineInput[], orderDiscount: Rupiah): Allocated[] {
  const rows = lines.map((l) => {
    const scaledQty = parseQty(l.qty);
    if (scaledQty === null) throw new RangeError(E.QTY_INVALID);
    if (scaledQty === 0n) throw new RangeError(E.QTY_NOT_POSITIVE);
    const gross = lineGross(l.unitPrice, l.qty) ?? 0n;
    if (l.itemDiscount > gross) throw new RangeError(E.ITEM_DISCOUNT_EXCEEDS_GROSS);
    return { line: l, gross, base: gross - l.itemDiscount, share: 0n, rem: 0n };
  });
  const sum = rows.reduce((s, r) => s + r.base, 0n);
  if (orderDiscount > sum) throw new RangeError(E.ORDER_DISCOUNT_EXCEEDS_NET);

  let left = orderDiscount;
  if (sum > 0n) {
    for (const r of rows) {
      r.share = (orderDiscount * r.base) / sum;
      r.rem = (orderDiscount * r.base) % sum;
      left -= r.share;
    }
  }
  // Sisa < jumlah baris ber-pecahan > 0, jadi baris dengan net 0 tidak pernah menerima sisa.
  const byRemainder = [...rows].sort((a, b) =>
    a.rem === b.rem ? a.line.lineNo - b.line.lineNo : a.rem > b.rem ? -1 : 1,
  );
  for (const r of byRemainder) {
    if (left === 0n) break;
    r.share += 1n;
    left -= 1n;
  }

  return rows.map((r) => ({
    lineNo: r.line.lineNo,
    gross: r.gross,
    discount: r.line.itemDiscount + r.share,
    net: r.base - r.share,
    taxable: r.line.taxable,
  }));
}

/**
 * Total nota sesuai BR-04-3. Semua nilai antara dinyatakan sebagai pecahan bilangan bulat; r() hanya
 * pada SC, PB1 (exclude), r(G_kena ÷ f) & PB1 atas SC (include). Masukan harus lolos `PricingInputSchema`.
 */
export function computeOrderTotals(input: PricingInput): PricingResult {
  const s = input.settings;
  assertInRange([
    input.orderDiscount,
    ...input.lines.flatMap((l) => [l.unitPrice, l.itemDiscount]),
  ]);
  const lines = allocate(input.lines, input.orderDiscount);

  let B = 0n;
  let Bk = 0n;
  let G = 0n;
  let Gk = 0n;
  for (const l of lines) {
    B += l.gross;
    G += l.net;
    if (l.taxable) {
      Bk += l.gross;
      Gk += l.net;
    }
  }

  const t = BigInt(s.taxBp);
  // f = fNum / fDen: 1 + t (include) atau 1 (exclude).
  const fNum = s.priceIncludesTax ? BP + t : 1n;
  const fDen = s.priceIncludesTax ? BP : 1n;
  const beforeDiscount = s.scBase === 'before_discount';
  const baseTaxable = beforeDiscount ? Bk : Gk;
  const baseExempt = beforeDiscount ? B - Bk : G - Gk;

  // D_kena = dKena / fNum; D = d / fNum (D_bebas tidak dibagi f).
  const dKena = baseTaxable * fDen;
  const d = dKena + baseExempt * fNum;
  const serviceCharge = G === 0n ? 0n : roundHalfUp(d * BigInt(s.scBp), fNum * BP);

  // k·SC_kena = scTaxNum / scTaxDen, dengan SC_kena = SC × D_kena ÷ D.
  const scTaxDen = d > 0n ? d : 1n;
  const scTaxNum = s.taxOnServiceCharge && d > 0n ? serviceCharge * dKena : 0n;
  const taxOnServiceCharge = roundHalfUp(scTaxNum * t, scTaxDen * BP);

  let taxTotal: Rupiah;
  let total: Rupiah;
  if (s.priceIncludesTax) {
    const taxMenu = Gk - roundHalfUp(Gk * BP, BP + t);
    taxTotal = taxMenu + taxOnServiceCharge;
    total = G + serviceCharge + taxOnServiceCharge;
  } else {
    // Satu pembulatan per nota: r((G_kena + k·SC_kena) × t).
    taxTotal = roundHalfUp((Gk * scTaxDen + scTaxNum) * t, scTaxDen * BP);
    total = G + serviceCharge + taxTotal;
  }

  const result: PricingResult = {
    lines: lines.map(({ lineNo, gross, discount, net }) => ({ lineNo, gross, discount, net })),
    grossTotal: B,
    discountTotal: B - G,
    netTotal: G,
    taxableNetTotal: Gk,
    serviceCharge,
    // Exclude: rincian PB1 menu = PB1 − PB1 atas SC (r monoton → ≥ 0).
    taxMenu: taxTotal - taxOnServiceCharge,
    taxOnServiceCharge,
    taxTotal,
    total,
  };
  assertInRange([
    ...result.lines.flatMap((l) => [l.gross, l.discount, l.net]),
    result.grossTotal,
    result.discountTotal,
    result.netTotal,
    result.taxableNetTotal,
    result.serviceCharge,
    result.taxMenu,
    result.taxOnServiceCharge,
    result.taxTotal,
    result.total,
  ]);
  return result;
}

/** Setiap komponen & total wajib 0..RUPIAH_MAX (K7); selain itu galat bernama. */
function assertInRange(values: readonly Rupiah[]): void {
  if (!values.every(isRupiahInRange)) throw new RangeError(E.AMOUNT_OUT_OF_RANGE);
}

/**
 * Pembulatan tunai ke bawah (BR-04-4): hanya tender tunai, tidak mengubah SC/PB1.
 * rounding = kelipatan_bawah(total) − total (≤ 0).
 */
export function applyCashRounding(
  total: Rupiah,
  settings: Pick<OutletTaxSettings, 'cashRoundingMode' | 'cashRoundingUnit'>,
  tender: TenderKind,
): CashRoundingResult {
  if (total < 0n) throw new RangeError(E.NEGATIVE_TOTAL);
  assertInRange([total]);
  if (tender !== 'cash' || settings.cashRoundingMode === 'none') {
    return { rounding: 0n, payable: total };
  }
  const unit = BigInt(settings.cashRoundingUnit);
  // BR-04-16: total positif di bawah kelipatan tidak boleh dibulatkan menjadi 0 (melanggar payment_money_ck).
  if (total < unit) {
    return { rounding: 0n, payable: total };
  }
  const rounding = -(total % unit);
  return { rounding, payable: total + rounding };
}
