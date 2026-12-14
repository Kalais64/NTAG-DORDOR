import { z } from 'zod';

import { singleLineText } from '../common/text.js';

/** Jenis metode bayar (`pos.payment_method_kind`); satu sumber untuk enum Postgres, event, dan galat. */
export const PaymentMethodKindSchema = z.enum([
  'cash',
  'qris_static',
  'edc',
  'qris_dynamic',
  'aggregator',
  'transfer',
]);

export type PaymentMethodKind = z.output<typeof PaymentMethodKindSchema>;

/** Kode metode bayar, unik per outlet (`pos.outlet_payment_method.code`; CHECK di DB = pola yang sama). */
export const PAYMENT_METHOD_CODE_PATTERN = /^[a-z0-9_]{2,30}$/;
export const PaymentMethodCodeSchema = z.string().regex(PAYMENT_METHOD_CODE_PATTERN);

export interface DefaultPaymentMethod {
  readonly code: string;
  readonly kind: PaymentMethodKind;
  readonly label: string;
  readonly isActive: boolean;
  readonly requiresReference: boolean;
}

const pm = (
  code: string,
  kind: PaymentMethodKind,
  label: string,
  isActive: boolean,
  requiresReference: boolean,
): DefaultPaymentMethod => Object.freeze({ code, kind, label, isActive, requiresReference });

/**
 * Metode bayar bawaan outlet baru (ERD §4/§5, F7): handler `OutletCreated` (CORE_POS-004) dan seed E1 (`cash`).
 * Tunai aktif; QRIS statis & EDC aktif + wajib no. referensi; aggregator ojol nonaktif sampai diaktifkan Owner.
 */
export const DEFAULT_PAYMENT_METHODS: readonly DefaultPaymentMethod[] = Object.freeze([
  pm('cash', 'cash', 'Tunai', true, false),
  pm('qris_static', 'qris_static', 'QRIS', true, true),
  pm('edc', 'edc', 'EDC', true, true),
  pm('gofood', 'aggregator', 'GoFood', false, true),
  pm('grabfood', 'aggregator', 'GrabFood', false, true),
  pm('shopeefood', 'aggregator', 'ShopeeFood', false, true),
]);

/** Label tampil metode bayar (CORE_POS-006): satu baris tanpa kontrol/baris baru, di-trim, 1–30 karakter. */
export const PaymentMethodLabelSchema = singleLineText(30);

/** `requiresReference` tidak berlaku untuk tunai (PATCH berisi field itu pada `cash` → 422 `NOT_APPLICABLE`). */
export const paymentMethodAcceptsReference = (kind: PaymentMethodKind): boolean => kind !== 'cash';

/** Satu metode bayar outlet di backoffice (CORE_POS-006). */
export const OutletPaymentMethodSchema = z.object({
  id: z.uuid(),
  code: PaymentMethodCodeSchema,
  kind: PaymentMethodKindSchema,
  label: z.string(),
  isActive: z.boolean(),
  requiresReference: z.boolean(),
});

/**
 * `GET /outlets/{outletId}/payment-methods` · izin `iam.outlet.settings.view`. `qris_dynamic` tidak dikirim sampai
 * integrasi Midtrans. `canEdit` = memegang `pos.settings.manage` di outlet itu.
 */
export const PaymentMethodsResponseSchema = z.object({
  methods: z.array(OutletPaymentMethodSchema),
  canEdit: z.boolean(),
});

/**
 * `PATCH /outlets/{outletId}/payment-methods/{methodId}` · izin `pos.settings.manage`, minimal satu field. `cash` +
 * `isActive: false` → 422 `CASH_ALWAYS_ACTIVE`; `cash` + `requiresReference` → 422 `NOT_APPLICABLE`; metode outlet/tenant
 * lain atau `qris_dynamic` → 404. Isi sama → 200 tanpa audit. Respons = metode setelah diubah.
 */
export const UpdatePaymentMethodRequestSchema = z
  .strictObject({
    isActive: z.boolean().optional(),
    requiresReference: z.boolean().optional(),
    label: PaymentMethodLabelSchema.optional(),
  })
  .refine(
    (v) => v.isActive !== undefined || v.requiresReference !== undefined || v.label !== undefined,
    { error: 'Minimal satu field diubah' },
  );
export const UpdatePaymentMethodResponseSchema = OutletPaymentMethodSchema;

export type OutletPaymentMethod = z.output<typeof OutletPaymentMethodSchema>;
export type PaymentMethodsResponse = z.output<typeof PaymentMethodsResponseSchema>;
export type UpdatePaymentMethodRequest = z.output<typeof UpdatePaymentMethodRequestSchema>;
