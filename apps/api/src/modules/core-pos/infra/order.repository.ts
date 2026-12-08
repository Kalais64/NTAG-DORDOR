import type { OrderTotals, Rupiah, ServiceType, TaxSettingsSnapshot } from '@seduhin/contracts';
import { and, asc, desc, eq } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { order, orderLine, outletPaymentMethod, payment } from './schema.js';

/**
 * Metode bayar `cash` outlet (FK `payment_method_fk`): yang aktif lebih dulu, lalu urut dibuat. `undefined` = outlet
 * belum punya metode `cash` sama sekali (setelan bawaan belum dibuat, CORE_POS-004).
 */
export async function findCashMethod(
  tx: Tx,
  outletId: string,
): Promise<{ id: string; isActive: boolean } | undefined> {
  const [row] = await tx
    .select({ id: outletPaymentMethod.id, isActive: outletPaymentMethod.isActive })
    .from(outletPaymentMethod)
    .where(and(eq(outletPaymentMethod.outletId, outletId), eq(outletPaymentMethod.kind, 'cash')))
    .orderBy(
      desc(outletPaymentMethod.isActive),
      asc(outletPaymentMethod.createdAt),
      asc(outletPaymentMethod.id),
    )
    .limit(1);
  return row;
}

export interface PaidOrderLineRow {
  id: string;
  lineNo: number;
  variantId: string;
  productId: string;
  productName: string;
  variantName: string;
  unitPrice: Rupiah;
  qty: number;
  taxable: boolean;
  gross: Rupiah;
  discount: Rupiah;
  net: Rupiah;
}

export interface PaidCashOrderRow {
  id: string;
  tenantId: string;
  outletId: string;
  receiptNo: string;
  deviceId: string;
  cashierUserId: string;
  serviceType: ServiceType;
  businessDate: string;
  label: string | null;
  tax: TaxSettingsSnapshot;
  totals: OrderTotals;
  lines: PaidOrderLineRow[];
  payment: {
    id: string;
    shiftId: string;
    paymentMethodId: string;
    amount: Rupiah;
    tendered: Rupiah;
    change: Rupiah;
  };
  at: Date;
}

/** Insert order `paid` + baris + payment `succeeded` (insert saja; koreksi lewat status, bukan UPDATE/DELETE). */
export async function insertPaidCashOrder(tx: Tx, o: PaidCashOrderRow): Promise<void> {
  const { tenantId, outletId, tax, totals, at } = o;
  await tx.insert(order).values({
    id: o.id,
    tenantId,
    outletId,
    receiptNo: o.receiptNo,
    deviceId: o.deviceId,
    cashierUserId: o.cashierUserId,
    channel: 'pos',
    serviceType: o.serviceType,
    status: 'paid',
    businessDate: o.businessDate,
    label: o.label,
    priceIncludesTax: tax.priceIncludesTax,
    taxBp: tax.taxBp,
    scBp: tax.scBp,
    scBase: tax.scBase,
    taxOnServiceCharge: tax.taxOnServiceCharge,
    cashRoundingMode: tax.cashRoundingMode,
    cashRoundingUnit: tax.cashRoundingUnit,
    taxSettingsVersion: tax.version,
    grossTotal: totals.gross,
    discountTotal: totals.discount,
    netTotal: totals.net,
    taxableNetTotal: totals.taxableNet,
    serviceCharge: totals.serviceCharge,
    taxTotal: totals.tax,
    roundingTotal: totals.rounding,
    grandTotal: totals.grandTotal,
    paidTotal: totals.paid,
    paidAt: at,
    createdAt: at,
    updatedAt: at,
  });
  await tx.insert(orderLine).values(
    o.lines.map((l) => ({
      id: l.id,
      tenantId,
      outletId,
      orderId: o.id,
      lineNo: l.lineNo,
      variantId: l.variantId,
      productId: l.productId,
      nameSnapshot: l.productName,
      variantNameSnapshot: l.variantName,
      unitPrice: l.unitPrice,
      qty: String(l.qty),
      taxable: l.taxable,
      grossAmount: l.gross,
      discountAmount: l.discount,
      netAmount: l.net,
      submittedAt: at,
      createdAt: at,
      updatedAt: at,
    })),
  );
  const p = o.payment;
  await tx.insert(payment).values({
    id: p.id,
    tenantId,
    outletId,
    orderId: o.id,
    shiftId: p.shiftId,
    paymentMethodId: p.paymentMethodId,
    kind: 'cash',
    amount: p.amount,
    tendered: p.tendered,
    changeAmount: p.change,
    status: 'succeeded',
    receivedBy: o.cashierUserId,
    paidAt: at,
    createdAt: at,
    updatedAt: at,
  });
}
