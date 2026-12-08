import { z } from 'zod';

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
