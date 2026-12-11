import { Injectable } from '@nestjs/common';
import type { OutletPaymentMethod } from '@seduhin/contracts';
import { and, asc, eq, ne, sql } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { outletPaymentMethod as t } from './schema.js';

const columns = {
  id: t.id,
  code: t.code,
  kind: t.kind,
  label: t.label,
  isActive: t.isActive,
  requiresReference: t.requiresReference,
};
export type PaymentMethodChange = Pick<
  OutletPaymentMethod,
  'isActive' | 'requiresReference' | 'label'
>;

/**
 * Baca/tulis `pos.outlet_payment_method` untuk setelan backoffice (CORE_POS-006) di transaksi pemanggil; tenant dari RLS
 * `tx`, outlet dari path yang sudah diotorisasi. `qris_dynamic` disembunyikan sampai integrasi Midtrans.
 */
@Injectable()
export class PaymentMethodRepository {
  /** Urut jenis (urutan enum `payment_method_kind`) lalu kode; baris bawaan dibuat satu statement (`created_at` sama). */
  async list(tx: Tx, outletId: string): Promise<OutletPaymentMethod[]> {
    return tx
      .select(columns)
      .from(t)
      .where(and(eq(t.outletId, outletId), ne(t.kind, 'qris_dynamic')))
      .orderBy(asc(t.kind), asc(t.code));
  }

  /** Metode `id` di outlet ini, baris dikunci (PATCH paralel diserialkan); tidak ada/outlet lain → undefined. */
  async lockOne(tx: Tx, outletId: string, id: string): Promise<OutletPaymentMethod | undefined> {
    const [row] = await tx
      .select(columns)
      .from(t)
      .where(and(eq(t.outletId, outletId), eq(t.id, id), ne(t.kind, 'qris_dynamic')))
      .for('update');
    return row;
  }

  async update(tx: Tx, outletId: string, id: string, next: PaymentMethodChange): Promise<void> {
    await tx
      .update(t)
      .set({ ...next, updatedAt: sql`now()` })
      .where(and(eq(t.outletId, outletId), eq(t.id, id)));
  }
}
