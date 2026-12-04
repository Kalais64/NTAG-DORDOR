import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { E1_IDS } from '../fixtures/e1.js';
import {
  ORDER_PAID,
  ORDER_SUBMITTED,
  OrderPaidV1Schema,
  OrderSubmittedV1Schema,
} from './events.js';

const I = E1_IDS;
const paid = {
  orderId: I.order.A_SNP,
  outletId: I.outlet.A_SNP,
  shiftId: I.shift.A_SNP_K1,
  businessDate: '2026-12-02',
  grandTotal: 80500,
  taxTotal: 7350,
  serviceCharge: 3500,
  rounding: -350,
  payments: [{ kind: 'cash', amount: 80500 }],
} satisfies z.input<typeof OrderPaidV1Schema>;
const submitted = {
  orderId: I.order.A_SNP,
  outletId: I.outlet.A_SNP,
  businessDate: '2026-12-02',
  lines: [
    {
      orderLineId: '01a22ee6-b000-7000-8000-0000a10a1001',
      productId: I.catalogA.arenLatte,
      variantId: I.catalogA.medium,
      qty: 1,
    },
  ],
};

describe('pos events v1 (CORE_POS-002)', () => {
  it('nama + versi event', () => {
    expect(ORDER_SUBMITTED).toEqual({ type: 'OrderSubmitted', version: 1 });
    expect(ORDER_PAID).toEqual({ type: 'OrderPaid', version: 1 });
  });

  it('OrderPaid: uang wire ↔ bigint, round-trip', () => {
    const d = z.decode(OrderPaidV1Schema, paid);
    expect(d.grandTotal).toBe(80_500n);
    expect(d.rounding).toBe(-350n);
    expect(z.encode(OrderPaidV1Schema, d)).toEqual(paid);
  });

  it.each([
    ['rounding positif', { rounding: 1 }],
    ['tanpa pembayaran', { payments: [] }],
    ['jenis bayar asing', { payments: [{ kind: 'kupon', amount: 1 }] }],
    ['total pecahan', { grandTotal: 1.5 }],
  ])('OrderPaid menolak: %s', (_n, patch) => {
    expect(OrderPaidV1Schema.safeParse({ ...paid, ...patch }).success).toBe(false);
  });

  it('OrderSubmitted: qty utuh positif, minimal satu baris', () => {
    expect(OrderSubmittedV1Schema.parse(submitted)).toEqual(submitted);
    const line = submitted.lines[0];
    for (const lines of [[], [{ ...line, qty: 0 }], [{ ...line, qty: 1.5 }]]) {
      expect(OrderSubmittedV1Schema.safeParse({ ...submitted, lines }).success).toBe(false);
    }
  });
});
