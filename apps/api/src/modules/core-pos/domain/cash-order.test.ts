// CORE_POS-002 domain: total nota tunai = fixture kontrak (E1_ORDER / E1-seed "Angka acuan"; A·SNP = C-1 CORE_POS-001).
import { RUPIAH_MAX } from '@seduhin/contracts';
import type { TaxSettingsSnapshot } from '@seduhin/contracts';
import { E1_CATALOG, E1_ORDER } from '@seduhin/contracts/fixtures/e1';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CreateCashOrderResponseSchema, TaxSettingsSnapshotSchema } from '@seduhin/contracts';
import { InsufficientTenderError, OrderAmountError, priceCashOrder } from './cash-order.js';

const snap = (o: keyof typeof E1_CATALOG): TaxSettingsSnapshot =>
  TaxSettingsSnapshotSchema.parse(E1_CATALOG[o].taxSettings);
const sale = (prices: [bigint, number][]) =>
  prices.map(([unitPrice, qty], i) => ({ lineNo: i + 1, unitPrice, qty, taxable: true }));
const totalsOf = (r: (typeof E1_ORDER)['responseA_SNP']) =>
  z.decode(CreateCashOrderResponseSchema, r).order.totals;

describe('priceCashOrder (CORE_POS-002)', () => {
  it('A·SNP (C-1): 1 Medium + 1 Large, tunai 100.000 → ditagih 80.500, kembali 19.500 (= E1_ORDER)', () => {
    const r = priceCashOrder(
      sale([
        [32_000n, 1],
        [38_000n, 1],
      ]),
      snap('A_SNP'),
      100_000n,
    );
    expect(r.totals).toEqual(totalsOf(E1_ORDER.responseA_SNP));
    expect(r.totals).toMatchObject({ grandTotal: 80_500n, rounding: -350n, tax: 7_350n });
    expect(r.change).toBe(19_500n);
    expect(r.lines).toEqual([
      { lineNo: 1, gross: 32_000n, discount: 0n, net: 32_000n },
      { lineNo: 2, gross: 38_000n, discount: 0n, net: 38_000n },
    ]);
  });

  it('A·KMG (default): 77.000 pas → kembali 0', () => {
    const r = priceCashOrder(
      sale([
        [32_000n, 1],
        [38_000n, 1],
      ]),
      snap('A_KMG'),
      77_000n,
    );
    expect(r.totals).toMatchObject({ net: 70_000n, serviceCharge: 0n, tax: 7_000n, rounding: 0n });
    expect(r.totals.grandTotal).toBe(77_000n);
    expect(r.change).toBe(0n);
  });

  it('B·SNP (include): 2 Medium + 1 Large → 89.000, PB1 8.091, kembali 11.000 (= E1_ORDER)', () => {
    const r = priceCashOrder(
      sale([
        [28_000n, 2],
        [33_000n, 1],
      ]),
      snap('B_SNP'),
      100_000n,
    );
    expect(r.totals).toEqual(totalsOf(E1_ORDER.responseB_SNP));
    expect(r.change).toBe(11_000n);
  });

  it('tunai kurang 1 rupiah → InsufficientTenderError { payable } (setelah pembulatan)', () => {
    const err = (() => {
      try {
        return priceCashOrder(
          sale([
            [32_000n, 1],
            [38_000n, 1],
          ]),
          snap('A_SNP'),
          80_499n,
        );
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(InsufficientTenderError);
    expect((err as InsufficientTenderError).payable).toBe(80_500n);
  });

  it('nilai di atas RUPIAH_MAX atau total 0 → OrderAmountError (bukan 500)', () => {
    expect(() => priceCashOrder(sale([[RUPIAH_MAX, 999]]), snap('A_KMG'), RUPIAH_MAX)).toThrow(
      OrderAmountError,
    );
    expect(() => priceCashOrder(sale([[0n, 1]]), snap('A_KMG'), 0n)).toThrow(OrderAmountError);
  });
});
