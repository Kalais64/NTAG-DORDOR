import * as contracts from '@seduhin/contracts';
import { describe, expect, it } from 'vitest';

import { applyCashRounding, computeOrderTotals, DEFAULT_OUTLET_TAX_SETTINGS } from './pricing.js';

describe('core-pos/domain pricing', () => {
  it('mengekspor ulang fungsi yang sama dengan contracts (satu implementasi server & POS)', () => {
    expect(computeOrderTotals).toBe(contracts.computeOrderTotals);
    expect(applyCashRounding).toBe(contracts.applyCashRounding);
  });

  it('E-1 dengan setelan default outlet', () => {
    const r = computeOrderTotals({
      lines: [
        { lineNo: 1, unitPrice: 28_000n, qty: '1', taxable: true, itemDiscount: 0n },
        { lineNo: 2, unitPrice: 25_000n, qty: '1', taxable: true, itemDiscount: 0n },
      ],
      orderDiscount: 0n,
      settings: DEFAULT_OUTLET_TAX_SETTINGS,
    });
    expect([r.taxTotal, r.total]).toEqual([5_300n, 58_300n]);
  });
});
