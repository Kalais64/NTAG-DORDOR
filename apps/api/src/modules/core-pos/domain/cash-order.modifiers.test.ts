// CORE_POS-007 domain: harga unit efektif (varian + modifier) dan guard `expectedTotal` (409 PRICE_CHANGED).
import { TaxSettingsSnapshotSchema } from '@seduhin/contracts';
import { E1_CATALOG } from '@seduhin/contracts/fixtures/e1';
import { describe, expect, it } from 'vitest';

import { InsufficientTenderError, priceCashOrder } from './cash-order.js';

const snapA = TaxSettingsSnapshotSchema.parse(E1_CATALOG.A_SNP.taxSettings);
const snapB = TaxSettingsSnapshotSchema.parse(E1_CATALOG.B_SNP.taxSettings);
// 2× Latte Large 38.000 + Oat 8.000 + Extra Shot 6.000 ×2 → unit efektif 58.000.
const line = { lineNo: 1, unitPrice: 58_000n, qty: 2, taxable: true };
const latte = [line];

describe('priceCashOrder + modifier (CORE_POS-007 AC1)', () => {
  it('A·SNP: gross 116.000, SC 5.800, PB1 12.180, bulat −480, ditagih 133.500, kembali 16.500', () => {
    const r = priceCashOrder(latte, snapA, 150_000n, 133_500n);
    expect(r.totals).toMatchObject({
      gross: 116_000n,
      serviceCharge: 5_800n,
      tax: 12_180n,
      rounding: -480n,
      grandTotal: 133_500n,
    });
    expect(r.change).toBe(16_500n);
  });

  it('B·SNP include: tambahan opsi ikut `taxable` produk (false → tanpa PB1)', () => {
    const taxed = priceCashOrder(latte, snapB, 200_000n);
    const free = priceCashOrder([{ ...line, taxable: false }], snapB, 200_000n);
    expect(taxed.totals).toMatchObject({ gross: 116_000n, taxableNet: 116_000n });
    expect(taxed.totals.tax).toBeGreaterThan(0n);
    expect(free.totals).toMatchObject({ gross: 116_000n, taxableNet: 0n, tax: 0n });
  });

  it('expectedTotal ≠ ditagih → PriceChangedError(payable), diperiksa sebelum tunai kurang', () => {
    expect(() => priceCashOrder(latte, snapA, 1_000n, 133_000n)).toThrow(
      expect.objectContaining({ name: 'PriceChangedError', payable: 133_500n }),
    );
    expect(() => priceCashOrder(latte, snapA, 1_000n, 133_500n)).toThrow(InsufficientTenderError);
    expect(() => priceCashOrder(latte, snapA, 1_000n)).toThrow(InsufficientTenderError);
  });
});
