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
