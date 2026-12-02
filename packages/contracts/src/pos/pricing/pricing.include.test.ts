// AC2 CORE_POS-001: tabel I-1..I-8 (harga sudah termasuk PB1).
import { describe, expect, it } from 'vitest';

import type { OutletTaxSettings } from '../tax-settings.js';
import { computeOrderTotals, type PricingLineInput } from './index.js';

const inc = (taxBp: number, scBp: number, scBase: 'A' | 'Bf', k: boolean): OutletTaxSettings => ({
  priceIncludesTax: true,
  taxBp,
  scBp,
  scBase: scBase === 'A' ? 'after_discount' : 'before_discount',
  taxOnServiceCharge: k,
  cashRoundingMode: 'none',
  cashRoundingUnit: 100,
});

const ln = (
  lineNo: number,
  price: number,
  opts: { taxable?: boolean; itemDiscount?: number; qty?: string } = {},
): PricingLineInput => ({
  lineNo,
  unitPrice: BigInt(price),
  qty: opts.qty ?? '1',
  taxable: opts.taxable ?? true,
  itemDiscount: BigInt(opts.itemDiscount ?? 0),
});

interface Row {
  id: string;
  settings: OutletTaxSettings;
  lines: PricingLineInput[];
  orderDiscount: number;
  B: number;
  G: number;
  Gk: number;
  SC: number;
  taxMenu: number;
  taxSc: number;
  total: number;
}

const X = { taxable: false };

const rows: Row[] = [
  // prettier-ignore
  { id: 'I-1', settings: inc(1000, 500, 'A', true), lines: [ln(1, 30_000), ln(2, 25_000)], orderDiscount: 0,
    B: 55_000, G: 55_000, Gk: 55_000, SC: 2_500, taxMenu: 5_000, taxSc: 250, total: 57_750 },
  // prettier-ignore
  { id: 'I-2', settings: inc(1000, 0, 'A', true), lines: [ln(1, 28_000, { qty: '2' }), ln(2, 33_000)], orderDiscount: 0,
    B: 89_000, G: 89_000, Gk: 89_000, SC: 0, taxMenu: 8_091, taxSc: 0, total: 89_000 },
  // prettier-ignore
  { id: 'I-3', settings: inc(1000, 500, 'A', false), lines: [ln(1, 30_000), ln(2, 25_000)], orderDiscount: 0,
    B: 55_000, G: 55_000, Gk: 55_000, SC: 2_500, taxMenu: 5_000, taxSc: 0, total: 57_500 },
  // prettier-ignore
  { id: 'I-4', settings: inc(1000, 500, 'A', true), lines: [ln(1, 44_000), ln(2, 44_000, X)], orderDiscount: 0,
    B: 88_000, G: 88_000, Gk: 44_000, SC: 4_200, taxMenu: 4_000, taxSc: 200, total: 92_400 },
  // prettier-ignore
  { id: 'I-5', settings: inc(1000, 500, 'Bf', true), lines: [ln(1, 30_000), ln(2, 25_000)], orderDiscount: 5_500,
    B: 55_000, G: 49_500, Gk: 49_500, SC: 2_500, taxMenu: 4_500, taxSc: 250, total: 52_250 },
  // prettier-ignore
  { id: 'I-6', settings: inc(1000, 1000, 'Bf', true), lines: [ln(1, 44_000), ln(2, 66_000, { taxable: false, itemDiscount: 22_000 })], orderDiscount: 0,
    B: 110_000, G: 88_000, Gk: 44_000, SC: 10_600, taxMenu: 4_000, taxSc: 400, total: 99_000 },
  // prettier-ignore
  { id: 'I-7', settings: inc(1000, 500, 'A', true), lines: [ln(1, 33_333), ln(2, 12_345, X)], orderDiscount: 1_000,
    B: 45_678, G: 44_678, Gk: 32_603, SC: 2_086, taxMenu: 2_964, taxSc: 148, total: 46_912 },
  // prettier-ignore
  { id: 'I-8', settings: inc(1000, 500, 'Bf', true), lines: [ln(1, 33_000, { itemDiscount: 33_000 })], orderDiscount: 0,
    B: 33_000, G: 0, Gk: 0, SC: 0, taxMenu: 0, taxSc: 0, total: 0 },
];

describe('pricing.include (AC2)', () => {
  it.each(rows)('$id', (row) => {
    const r = computeOrderTotals({
      lines: row.lines,
      orderDiscount: BigInt(row.orderDiscount),
      settings: row.settings,
    });
    expect({
      B: r.grossTotal,
      G: r.netTotal,
      Gk: r.taxableNetTotal,
      SC: r.serviceCharge,
      taxMenu: r.taxMenu,
      taxSc: r.taxOnServiceCharge,
      total: r.total,
    }).toEqual({
      B: BigInt(row.B),
      G: BigInt(row.G),
      Gk: BigInt(row.Gk),
      SC: BigInt(row.SC),
      taxMenu: BigInt(row.taxMenu),
      taxSc: BigInt(row.taxSc),
      total: BigInt(row.total),
    });
    // Include: PB1 menu sudah di dalam G; tax_total = PB1 menu + PB1 atas SC.
    expect(r.taxTotal).toBe(r.taxMenu + r.taxOnServiceCharge);
    expect(r.total).toBe(r.netTotal + r.serviceCharge + r.taxOnServiceCharge);
  });
});
