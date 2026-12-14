// AC3 CORE_POS-001: tabel C-1..C-6 (pembulatan tunai).
import { describe, expect, it } from 'vitest';

import type { OutletTaxSettings } from '../tax-settings.js';
import { applyCashRounding, computeOrderTotals } from './index.js';

const settings = (
  mode: 'none' | 'down',
  unit: 100 | 500 | 1000,
  base: 'E-1' | 'E-2' = 'E-2',
): OutletTaxSettings => ({
  priceIncludesTax: false,
  taxBp: 1000,
  scBp: base === 'E-2' ? 500 : 0,
  scBase: 'after_discount',
  taxOnServiceCharge: true,
  cashRoundingMode: mode,
  cashRoundingUnit: unit,
});

const totalsFor = (s: OutletTaxSettings, prices: number[]) =>
  computeOrderTotals({
    lines: prices.map((p, i) => ({
      lineNo: i + 1,
      unitPrice: BigInt(p),
      qty: '1',
      taxable: true,
      itemDiscount: 0n,
    })),
    orderDiscount: 0n,
    settings: s,
  });

// prettier-ignore
const rows = [
  { id: 'C-1', s: settings('down', 500), tender: 'cash', prices: [32_000, 38_000], rounding: -350, payable: 80_500 },
  { id: 'C-2', s: settings('down', 1000), tender: 'cash', prices: [32_000, 38_000], rounding: -850, payable: 80_000 },
  { id: 'C-3', s: settings('down', 100), tender: 'cash', prices: [32_000, 38_000], rounding: -50, payable: 80_800 },
  { id: 'C-4', s: settings('down', 500), tender: 'non_cash', prices: [32_000, 38_000], rounding: 0, payable: 80_850 },
  { id: 'C-5', s: settings('none', 100), tender: 'cash', prices: [32_000, 38_000], rounding: 0, payable: 80_850 },
  { id: 'C-6', s: settings('down', 100, 'E-1'), tender: 'cash', prices: [28_000, 25_000], rounding: 0, payable: 58_300 },
] as const;

describe('pricing.cash-rounding (AC3)', () => {
  it.each(rows)('$id', (row) => {
    const totals = totalsFor(row.s, [...row.prices]);
    const before = { sc: totals.serviceCharge, tax: totals.taxTotal, total: totals.total };
    const r = applyCashRounding(totals.total, row.s, row.tender);
    expect(r).toEqual({ rounding: BigInt(row.rounding), payable: BigInt(row.payable) });
    // Pembulatan tidak mengubah SC/PB1/total nota.
    expect({ sc: totals.serviceCharge, tax: totals.taxTotal, total: totals.total }).toEqual(before);
  });

  it('dasar C-1..C-5: SC 3.500 dan PB1 7.350 tidak berubah, total 80.850', () => {
    const t = totalsFor(settings('down', 500), [32_000, 38_000]);
    applyCashRounding(t.total, settings('down', 500), 'cash');
    expect([t.serviceCharge, t.taxTotal, t.total]).toEqual([3_500n, 7_350n, 80_850n]);
  });

  it('BR-04-16: total positif < cashRoundingUnit tidak dibulatkan menjadi 0', () => {
    expect(applyCashRounding(50n, settings('down', 100), 'cash')).toEqual({
      rounding: 0n,
      payable: 50n,
    });
    expect(applyCashRounding(450n, settings('down', 500), 'cash')).toEqual({
      rounding: 0n,
      payable: 450n,
    });
    expect(applyCashRounding(0n, settings('down', 500), 'cash')).toEqual({
      rounding: 0n,
      payable: 0n,
    });
  });
});
