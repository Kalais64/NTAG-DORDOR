import { z } from 'zod';

import { BusinessDateSchema } from '../common/http.js';
import { RupiahCodec, SignedRupiahCodec } from '../common/rupiah.js';
import { PaymentMethodKindSchema } from './payment-method.js';

// Event outbox core-pos v1 (ADR-001 §9: skema Zod per versi). Payload jsonb = bentuk wire (Rupiah angka).
// Menambah field opsional = versi sama; mengubah/menghapus field = versi baru.

/** Baris order dikirim ke dapur/bar (BP-05). Pendengar: mod-kds, mod-crm, mod-table-qr. */
export const ORDER_SUBMITTED = { type: 'OrderSubmitted', version: 1 } as const;
export const OrderSubmittedV1Schema = z.object({
  orderId: z.uuid(),
  outletId: z.uuid(),
  businessDate: BusinessDateSchema,
  lines: z
    .array(
      z.object({
        orderLineId: z.uuid(),
        productId: z.uuid(),
        variantId: z.uuid(),
        /** Qty utuh (E1); qty pecahan kelak = `OrderSubmitted` v2. */
        qty: z.int().positive(),
      }),
    )
    .min(1),
});

/** Order lunas. Pendengar: mod-kds, mod-inventory, mod-crm, mod-accounting, mod-table-qr, core-report. */
export const ORDER_PAID = { type: 'OrderPaid', version: 1 } as const;
export const OrderPaidV1Schema = z.object({
  orderId: z.uuid(),
  outletId: z.uuid(),
  shiftId: z.uuid(),
  businessDate: BusinessDateSchema,
  grandTotal: RupiahCodec,
  taxTotal: RupiahCodec,
  serviceCharge: RupiahCodec,
  /** Pembulatan tunai, ≤ 0. */
  rounding: SignedRupiahCodec.refine((r) => r <= 0n),
  payments: z.array(z.object({ kind: PaymentMethodKindSchema, amount: RupiahCodec })).min(1),
});

/**
 * Setelan pajak outlet berubah (CORE_POS-005): `version` = versi baru. Konsumen = relay SSE saja (ref `{outletId}`);
 * POS mengambil ulang snapshot. Tanpa pendengar server.
 */
export const TAX_SETTINGS_CHANGED = { type: 'TaxSettingsChanged', version: 1 } as const;
export const TaxSettingsChangedV1Schema = z.object({
  outletId: z.uuid(),
  version: z.int().positive(),
});

export type OrderSubmittedV1 = z.output<typeof OrderSubmittedV1Schema>;
export type OrderPaidV1 = z.output<typeof OrderPaidV1Schema>;
export type TaxSettingsChangedV1 = z.output<typeof TaxSettingsChangedV1Schema>;
