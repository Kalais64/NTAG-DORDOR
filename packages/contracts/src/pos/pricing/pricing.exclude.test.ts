// AC1 CORE_POS-001: tabel E-1..E-8 (harga belum termasuk PB1).
import { describe, expect, it } from 'vitest';

import type { OutletTaxSettings } from '../tax-settings.js';
import { computeOrderTotals, type PricingLineInput } from './index.js';

const exc = (taxBp: number, scBp: number, scBase: 'A' | 'Bf', k: boolean): OutletTaxSettings => ({
  priceIncludesTax: false,
  taxBp,
  scBp,
  scBase: scBase === 'A' ? 'after_discount' : 'before_discount',
  taxOnServiceCharge: k,
  cashRoundingMode: 'none',
  cashRoundingUnit: 100,
});

const ln = (lineNo: number, price: number, taxable = true, itemDiscount = 0): PricingLineInput => ({
  lineNo,
  unitPrice: BigInt(price),
  qty: '1',
  taxable,
  itemDiscount: BigInt(itemDiscount),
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
  PB1: number;
  total: number;
}

const rows: Row[] = [
  // prettier-ignore
  { id: 'E-1', settings: exc(1000, 0, 'A', true), lines: [ln(1, 28_000), ln(2, 25_000)], orderDiscount: 0,
    B: 53_000, G: 53_000, Gk: 53_000, SC: 0, PB1: 5_300, total: 58_300 },
  // prettier-ignore
  { id: 'E-2', settings: exc(1000, 500, 'A', true), lines: [ln(1, 32_000), ln(2, 38_000)], orderDiscount: 10_000,
    B: 70_000, G: 60_000, Gk: 60_000, SC: 3_000, PB1: 6_300, total: 69_300 },
  // prettier-ignore
  { id: 'E-3', settings: exc(1000, 500, 'Bf', true), lines: [ln(1, 32_000), ln(2, 38_000)], orderDiscount: 10_000,
    B: 70_000, G: 60_000, Gk: 60_000, SC: 3_500, PB1: 6_350, total: 69_850 },
  // prettier-ignore
  { id: 'E-4', settings: exc(1000, 500, 'A', false), lines: [ln(1, 32_000), ln(2, 38_000)], orderDiscount: 10_000,
    B: 70_000, G: 60_000, Gk: 60_000, SC: 3_000, PB1: 6_000, total: 69_000 },
  // prettier-ignore
  { id: 'E-5', settings: exc(1000, 500, 'A', true), lines: [ln(1, 32_000), ln(2, 85_000, false)], orderDiscount: 0,
    B: 117_000, G: 117_000, Gk: 32_000, SC: 5_850, PB1: 3_360, total: 126_210 },
  // prettier-ignore
  { id: 'E-6', settings: exc(0, 500, 'A', true), lines: [ln(1, 32_000), ln(2, 38_000)], orderDiscount: 0,
    B: 70_000, G: 70_000, Gk: 70_000, SC: 3_500, PB1: 0, total: 73_500 },
  // prettier-ignore
  { id: 'E-7', settings: exc(1000, 0, 'A', true), lines: [ln(1, 12_345)], orderDiscount: 0,
    B: 12_345, G: 12_345, Gk: 12_345, SC: 0, PB1: 1_235, total: 13_580 },
  // prettier-ignore
  { id: 'E-8', settings: exc(1000, 1000, 'Bf', true), lines: [ln(1, 44_000), ln(2, 66_000, false, 22_000)], orderDiscount: 0,
    B: 110_000, G: 88_000, Gk: 44_000, SC: 11_000, PB1: 4_840, total: 103_840 },
];

describe('pricing.exclude (AC1)', () => {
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
      PB1: r.taxTotal,
      total: r.total,
    }).toEqual({
      B: BigInt(row.B),
      G: BigInt(row.G),
      Gk: BigInt(row.Gk),
      SC: BigInt(row.SC),
      PB1: BigInt(row.PB1),
      total: BigInt(row.total),
    });
    // Exclude: Total = G + SC + PB1; rincian PB1 menu + PB1 atas SC = PB1.
    expect(r.total).toBe(r.netTotal + r.serviceCharge + r.taxTotal);
    expect(r.taxMenu + r.taxOnServiceCharge).toBe(r.taxTotal);
    expect(r.discountTotal).toBe(r.grossTotal - r.netTotal);
  });

  it('E-5: PB1 atas SC hanya dari bagian SC baris kena PB1 (SC_kena 1.600 → 160)', () => {
    const r = computeOrderTotals({
      lines: [ln(1, 32_000), ln(2, 85_000, false)],
      orderDiscount: 0n,
      settings: exc(1000, 500, 'A', true),
    });
    expect(r.taxOnServiceCharge).toBe(160n);
    expect(r.taxMenu).toBe(3_200n);
  });

  it('qty desimal: bruto baris = r(harga × qty), setengah ke atas', () => {
    const r = computeOrderTotals({
      lines: [{ ...ln(1, 12_345), qty: '0.5' }],
      orderDiscount: 0n,
      settings: exc(1000, 0, 'A', true),
    });
    expect(r.lines[0]?.gross).toBe(6_173n); // 6.172,5 → 6.173
  });
});
