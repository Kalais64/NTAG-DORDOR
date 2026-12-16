import { z } from 'zod';

import {
  MODIFIER_MAX_QTY_LIMIT,
  ModifierSelectionSchema,
  TaxSettingsSnapshotSchema,
} from '../catalog/index.js';
import { BusinessDateSchema, TimestampSchema } from '../common/http.js';
import { RupiahCodec, SignedRupiahCodec } from '../common/rupiah.js';
import { singleLineText } from '../common/text.js';

// CORE_POS-002 · `POST /pos/orders` (Bearer PIN, izin `pos.order.create` + `pos.payment.cash`,
// header `Idempotency-Key` UUIDv7). Server menghitung ulang harga; klien tidak pernah mengirim harga.
// CORE_POS-007: `lines[].modifiers` (pilihan opsi, harga dari katalog server) + `expectedTotal` (guard kesegaran harga).

export const ServiceTypeSchema = z.enum(['dine_in', 'take_away']);

export const CreateCashOrderRequestSchema = z.strictObject({
  serviceType: ServiceTypeSchema,
  /** Nama pelanggan / nomor meja bebas. */
  label: singleLineText(40).optional(),
  lines: z
    .array(
      z.strictObject({
        variantId: z.uuid(),
        qty: z.int().min(1).max(999),
        /** Tanpa field = `[]`. Strict: `priceDelta`/`unitPrice`/`modifiersTotal` di body → 400 `VALIDATION`. */
        modifiers: ModifierSelectionSchema.optional(),
      }),
    )
    .min(1)
    .max(100),
  /**
   * Total yang ditampilkan klien (pratinjau, termasuk pembulatan tunai). Hanya guard kesegaran, bukan sumber harga:
   * ≠ total server → 409 `PRICE_CHANGED`. Tanpa field = tidak dicek (perilaku E1).
   */
  expectedTotal: RupiahCodec.optional(),
  payment: z.strictObject({ kind: z.literal('cash'), tendered: RupiahCodec }),
});

/** Salinan opsi modifier pada nota (`pos.order_line_modifier`): nama & harga saat order, tidak ikut ubahan katalog. */
export const OrderLineModifierSchema = z.object({
  optionId: z.uuid(),
  groupName: z.string().min(1),
  optionName: z.string().min(1),
  /** Tambahan harga per 1 qty opsi per unit baris. */
  priceDelta: RupiahCodec,
  qty: z.int().min(1).max(MODIFIER_MAX_QTY_LIMIT),
});

export const OrderLineSchema = z.object({
  lineNo: z.int().positive(),
  productName: z.string().min(1),
  variantName: z.string().min(1),
  /** Harga varian (tanpa modifier). */
  unitPrice: RupiahCodec,
  /**
   * CORE_POS-007: Σ(`priceDelta` × `qty`) per unit; `gross` = (`unitPrice` + `modifiersTotal`) × `qty`. Server selalu
   * mengisi kedua field ini; opsional di skema hanya agar mock/klien lama tetap valid (aditif).
   */
  modifiersTotal: RupiahCodec.optional(),
  /** Urut tampil katalog; `[]` bila tanpa modifier. */
  modifiers: z.array(OrderLineModifierSchema).optional(),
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
export type OrderLineModifier = z.output<typeof OrderLineModifierSchema>;
export type OrderTotals = z.output<typeof OrderTotalsSchema>;
export type CreateCashOrderResponse = z.output<typeof CreateCashOrderResponseSchema>;
