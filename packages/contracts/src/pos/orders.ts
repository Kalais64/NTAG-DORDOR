import { z } from 'zod';

import { TaxSettingsSnapshotSchema } from '../catalog/index.js';
import { BusinessDateSchema, TimestampSchema } from '../common/http.js';
import { RupiahCodec, SignedRupiahCodec } from '../common/rupiah.js';
import { singleLineText } from '../common/text.js';

// CORE_POS-002 · `POST /pos/orders` (Bearer PIN, izin `pos.order.create` + `pos.payment.cash`,
// header `Idempotency-Key` UUIDv7). Server menghitung ulang harga; klien tidak pernah mengirim harga.

export const ServiceTypeSchema = z.enum(['dine_in', 'take_away']);

export const CreateCashOrderRequestSchema = z.strictObject({
  serviceType: ServiceTypeSchema,
  /** Nama pelanggan / nomor meja bebas. */
  label: singleLineText(40).optional(),
  lines: z
    .array(z.strictObject({ variantId: z.uuid(), qty: z.int().min(1).max(999) }))
    .min(1)
    .max(100),
  payment: z.strictObject({ kind: z.literal('cash'), tendered: RupiahCodec }),
});

export const OrderLineSchema = z.object({
  lineNo: z.int().positive(),
  productName: z.string().min(1),
  variantName: z.string().min(1),
  unitPrice: RupiahCodec,
  /**
   * Respons: bilangan bulat (E1 hanya menjual qty utuh). ERD `pos.order_line.qty` = `numeric(14,4)`;
   * server WAJIB menolak/menjaga nilai pecahan sebelum mengisi field ini (mis. `1.5000` dari DB → error,
   * bukan dibulatkan diam-diam). Bila qty pecahan diizinkan kelak, ganti tipe ini (breaking change).
   */
  qty: z.int().positive(),
  gross: RupiahCodec,
  discount: RupiahCodec,
  net: RupiahCodec,
});

/** Nama field mengikuti kolom `pos.order`; nilainya = `computeOrderTotals` + `applyCashRounding`. */
export const OrderTotalsSchema = z.object({
  gross: RupiahCodec,
  discount: RupiahCodec,
  net: RupiahCodec,
  taxableNet: RupiahCodec,
  serviceCharge: RupiahCodec,
  /** PB1 total (include: sudah termasuk di `net`). */
  tax: RupiahCodec,
  /** Pembulatan tunai, ≤ 0. */
  rounding: SignedRupiahCodec.refine((r) => r <= 0n),
  grandTotal: RupiahCodec,
  paid: RupiahCodec,
});

/** `OUTLET-PERANGKAT-urut`, urut minimal 4 digit (`SNP-K1-0001`, `SNP-K1-10000`). */
export const RECEIPT_NO_PATTERN = /^[A-Z0-9]+-[A-Z0-9]+-\d{4,}$/;

export const CreateCashOrderResponseSchema = z.object({
  order: z.object({
    id: z.uuid(),
    receiptNo: z.string().regex(RECEIPT_NO_PATTERN),
    /** Disimpan POS per perangkat (persiapan nomor nota offline). */
    receiptSeq: z.int().positive(),
    status: z.literal('paid'),
    businessDate: BusinessDateSchema,
    serviceType: ServiceTypeSchema,
    label: z.string().nullable(),
    lines: z.array(OrderLineSchema).min(1),
    totals: OrderTotalsSchema,
    taxSnapshot: TaxSettingsSnapshotSchema,
    payment: z.object({
      id: z.uuid(),
      amount: RupiahCodec,
      tendered: RupiahCodec,
      change: RupiahCodec,
    }),
    createdAt: TimestampSchema,
  }),
});

export type ServiceType = z.output<typeof ServiceTypeSchema>;
export type CreateCashOrderRequest = z.output<typeof CreateCashOrderRequestSchema>;
export type OrderLine = z.output<typeof OrderLineSchema>;
export type OrderTotals = z.output<typeof OrderTotalsSchema>;
export type CreateCashOrderResponse = z.output<typeof CreateCashOrderResponseSchema>;
