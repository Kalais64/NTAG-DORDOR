// AC5 CORE_POS-001: setelan di luar rentang / masukan salah ditolak Zod dengan galat bernama.
import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_OUTLET_TAX_SETTINGS,
  OutletTaxSettingsSchema,
  type OutletTaxSettings,
} from '../tax-settings.js';
import {
  applyCashRounding,
  computeOrderTotals,
  PRICING_ERROR,
  PricingInputSchema,
} from './index.js';

const settings: OutletTaxSettings = {
  priceIncludesTax: false,
  taxBp: 1000,
  scBp: 500,
  scBase: 'after_discount',
  taxOnServiceCharge: true,
  cashRoundingMode: 'down',
  cashRoundingUnit: 500,
};

const line = { lineNo: 1, unitPrice: 30_000n, qty: '1', taxable: true, itemDiscount: 0n };
const valid = { lines: [line, { ...line, lineNo: 2 }], orderDiscount: 0n, settings };

/** Alur pemakai: validasi Zod dulu, fungsi hanya dipanggil bila valid. */
function guarded(raw: unknown) {
  const compute = vi.fn(computeOrderTotals);
  const parsed = PricingInputSchema.safeParse(raw);
  if (parsed.success) compute(parsed.data);
  return { compute, messages: parsed.success ? [] : parsed.error.issues.map((i) => i.message) };
}

const cases: [string, unknown, string][] = [
  [
    'tax_bp > 1000',
    { ...valid, settings: { ...settings, taxBp: 1001 } },
    PRICING_ERROR.TAX_BP_OUT_OF_RANGE,
  ],
  [
    'tax_bp < 0',
    { ...valid, settings: { ...settings, taxBp: -1 } },
    PRICING_ERROR.TAX_BP_OUT_OF_RANGE,
  ],
  [
    'tax_bp bukan bulat',
    { ...valid, settings: { ...settings, taxBp: 10.5 } },
    PRICING_ERROR.TAX_BP_OUT_OF_RANGE,
  ],
  [
    'sc_bp > 10000',
    { ...valid, settings: { ...settings, scBp: 10_001 } },
    PRICING_ERROR.SC_BP_OUT_OF_RANGE,
  ],
  [
    'kelipatan 200',
    { ...valid, settings: { ...settings, cashRoundingUnit: 200 } },
    PRICING_ERROR.CASH_ROUNDING_UNIT_INVALID,
  ],
  [
    'kelipatan 0',
    { ...valid, settings: { ...settings, cashRoundingUnit: 0 } },
    PRICING_ERROR.CASH_ROUNDING_UNIT_INVALID,
  ],
  ['qty 0', { ...valid, lines: [{ ...line, qty: '0' }] }, PRICING_ERROR.QTY_NOT_POSITIVE],
  ['qty 0.0000', { ...valid, lines: [{ ...line, qty: '0.0000' }] }, PRICING_ERROR.QTY_NOT_POSITIVE],
  ['qty negatif', { ...valid, lines: [{ ...line, qty: '-1' }] }, PRICING_ERROR.QTY_INVALID],
  [
    'qty > 4 desimal',
    { ...valid, lines: [{ ...line, qty: '1.00001' }] },
    PRICING_ERROR.QTY_INVALID,
  ],
  ['qty number (float)', { ...valid, lines: [{ ...line, qty: 1.5 }] }, PRICING_ERROR.QTY_INVALID],
  [
    'diskon item > bruto baris',
    { ...valid, lines: [{ ...line, itemDiscount: 30_001n }] },
    PRICING_ERROR.ITEM_DISCOUNT_EXCEEDS_GROSS,
  ],
  [
    'diskon order > net',
    { ...valid, lines: [{ ...line, itemDiscount: 1_000n }], orderDiscount: 29_001n },
    PRICING_ERROR.ORDER_DISCOUNT_EXCEEDS_NET,
  ],
  ['0 baris', { ...valid, lines: [] }, PRICING_ERROR.NO_LINES],
  ['line_no ganda', { ...valid, lines: [line, line] }, PRICING_ERROR.DUPLICATE_LINE_NO],
  [
    'harga negatif',
    { ...valid, lines: [{ ...line, unitPrice: -1n }] },
    PRICING_ERROR.RUPIAH_INVALID,
  ],
  [
    'harga number, bukan bigint',
    { ...valid, lines: [{ ...line, unitPrice: 30_000 }] },
    PRICING_ERROR.RUPIAH_INVALID,
  ],
  ['diskon order negatif', { ...valid, orderDiscount: -1n }, PRICING_ERROR.RUPIAH_INVALID],
];

describe('pricing.validation (AC5)', () => {
  it.each(cases)('%s → galat bernama, fungsi tidak dipanggil', (_name, raw, code) => {
    const { compute, messages } = guarded(raw);
    expect(messages).toContain(code);
    expect(compute).not.toHaveBeenCalled();
  });

  it('masukan valid (termasuk batas: diskon = bruto, diskon order = net) dipanggil', () => {
    const edge = {
      ...valid,
      lines: [
        { ...line, itemDiscount: 30_000n },
        { ...line, lineNo: 2 },
      ],
      orderDiscount: 30_000n,
      settings: { ...settings, taxBp: 1000, scBp: 10_000, cashRoundingUnit: 1000 },
    };
    expect(guarded(valid).compute).toHaveBeenCalledOnce();
    expect(guarded(edge).compute).toHaveBeenCalledOnce();
  });

  it('OutletTaxSettingsSchema menolak field tak dikenal dan menerima default ERD (BR-01-7)', () => {
    expect(OutletTaxSettingsSchema.safeParse({ ...settings, extra: 1 }).success).toBe(false);
    expect(OutletTaxSettingsSchema.parse(DEFAULT_OUTLET_TAX_SETTINGS)).toEqual({
      priceIncludesTax: false,
      taxBp: 1000,
      scBp: 0,
      scBase: 'after_discount',
      taxOnServiceCharge: true,
      cashRoundingMode: 'none',
      cashRoundingUnit: 100,
    });
  });

  it('fungsi menolak masukan yang tidak lolos skema (pertahanan berlapis)', () => {
    const over = { ...valid, lines: [{ ...line, itemDiscount: 30_001n }] };
    expect(() => computeOrderTotals(over)).toThrow(PRICING_ERROR.ITEM_DISCOUNT_EXCEEDS_GROSS);
    expect(() => computeOrderTotals({ ...valid, orderDiscount: 60_001n })).toThrow(
      PRICING_ERROR.ORDER_DISCOUNT_EXCEEDS_NET,
    );
    expect(() => applyCashRounding(-1n, settings, 'cash')).toThrow(PRICING_ERROR.NEGATIVE_TOTAL);
  });

  it.each([
    ['abc', PRICING_ERROR.QTY_INVALID],
    ['-1', PRICING_ERROR.QTY_INVALID],
    ['1.00001', PRICING_ERROR.QTY_INVALID],
    ['0', PRICING_ERROR.QTY_NOT_POSITIVE],
    ['0.0000', PRICING_ERROR.QTY_NOT_POSITIVE],
  ])('fungsi menolak qty %s dengan %s, bukan galat diskon', (qty, code) => {
    const bad = { ...valid, lines: [{ ...line, qty }] };
    expect(() => computeOrderTotals(bad)).toThrow(code);
    expect(() => computeOrderTotals(bad)).not.toThrow(PRICING_ERROR.ITEM_DISCOUNT_EXCEEDS_GROSS);
  });

  it('DEFAULT_OUTLET_TAX_SETTINGS beku dan tidak bisa diubah', () => {
    expect(Object.isFrozen(DEFAULT_OUTLET_TAX_SETTINGS)).toBe(true);
    const mutable = DEFAULT_OUTLET_TAX_SETTINGS as OutletTaxSettings;
    expect(() => {
      mutable.taxBp = 0;
    }).toThrow(TypeError);
    expect(() => {
      Object.assign(mutable, { scBp: 500 });
    }).toThrow(TypeError);
    expect(DEFAULT_OUTLET_TAX_SETTINGS.taxBp).toBe(1000);
    expect(DEFAULT_OUTLET_TAX_SETTINGS.scBp).toBe(0);
  });
});
