// CORE_POS-004: konstanta setelan bawaan outlet (satu sumber handler `OutletCreated` + seed) dan pendengar katalog.
import { describe, expect, it } from 'vitest';

import { ERROR_STATUS } from '../common/http.js';
import { EVENT_REGISTRY } from '../events/registry.js';
import { DEFAULT_SHIFT_SETTINGS } from '../shift/index.js';
import {
  DEFAULT_PAYMENT_METHODS,
  PaymentMethodCodeSchema,
  PaymentMethodKindSchema,
} from './payment-method.js';
import { DEFAULT_OUTLET_TAX_SETTINGS, OutletTaxSettingsSchema } from './tax-settings.js';

describe('setelan bawaan outlet (CORE_POS-004)', () => {
  it('metode bayar F7: 6 kode unik sah, 3 aktif (cash/qris_static/edc), 3 aggregator nonaktif', () => {
    const codes = DEFAULT_PAYMENT_METHODS.map((m) => m.code);
    expect(new Set(codes).size).toBe(6);
    for (const m of DEFAULT_PAYMENT_METHODS) {
      expect(PaymentMethodCodeSchema.safeParse(m.code).success).toBe(true);
      expect(PaymentMethodKindSchema.safeParse(m.kind).success).toBe(true);
    }
    expect(DEFAULT_PAYMENT_METHODS.filter((m) => m.isActive).map((m) => m.code)).toEqual([
      'cash',
      'qris_static',
      'edc',
    ]);
    const off = DEFAULT_PAYMENT_METHODS.filter((m) => !m.isActive);
    expect(off.map((m) => [m.code, m.kind])).toEqual([
      ['gofood', 'aggregator'],
      ['grabfood', 'aggregator'],
      ['shopeefood', 'aggregator'],
    ]);
    const ref = (c: string) => DEFAULT_PAYMENT_METHODS.find((m) => m.code === c)?.requiresReference;
    expect([ref('cash'), ref('qris_static'), ref('edc')]).toEqual([false, true, true]);
    expect(Object.isFrozen(DEFAULT_PAYMENT_METHODS[0])).toBe(true);
  });

  it('kode metode bayar: huruf kecil/angka/_ 2–30', () => {
    for (const bad of ['Tunai', 'x', 'a-b', 'a'.repeat(31), ''])
      expect(PaymentMethodCodeSchema.safeParse(bad).success).toBe(false);
    expect(PaymentMethodCodeSchema.safeParse('edc_2').success).toBe(true);
  });

  it('pajak & shift default ERD §5; OUTLET_NOT_READY 409; CORE_POS + CORE_SHIFT pendengar OutletCreated@1', () => {
    expect(OutletTaxSettingsSchema.parse(DEFAULT_OUTLET_TAX_SETTINGS)).toMatchObject({
      priceIncludesTax: false,
      taxBp: 1000,
      scBp: 0,
      cashRoundingMode: 'none',
    });
    expect(DEFAULT_SHIFT_SETTINGS).toEqual({
      defaultOpeningFloat: 0n,
      cashVarianceTolerance: 10_000n,
      cashOutApprovalLimit: 100_000n,
      blindClose: true,
      dayAutoCloseDelayMinutes: 60,
    });
    expect(ERROR_STATUS.OUTLET_NOT_READY).toBe(409);
    expect(EVENT_REGISTRY.get('OutletCreated@1')?.listeners).toEqual(['CORE_POS', 'CORE_SHIFT']);
  });
});
