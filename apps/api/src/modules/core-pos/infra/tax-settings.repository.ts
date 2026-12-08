import { Injectable } from '@nestjs/common';
import { TaxSettingsSnapshotSchema } from '@seduhin/contracts';
import type { TaxSettingsSnapshot } from '@seduhin/contracts';
import { eq } from 'drizzle-orm';

import { ApiException } from '../../../platform/http/api-exception.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { outletTaxSettings as t } from './schema.js';

/** Setelan bawaan outlet belum dibuat (CORE_POS-004): gagal tertutup, tanpa nilai tebakan. */
export const outletNotReady = () =>
  new ApiException('OUTLET_NOT_READY', 'Outlet belum siap: setelan bawaan belum dibuat');

/**
 * Baca `pos.outlet_tax_settings` (satu per outlet) di transaksi pemanggil; tenant dari RLS `tx`. Baris belum ada
 * (handler `OutletCreated` belum jalan) → 409 `OUTLET_NOT_READY`, gagal tertutup tanpa nilai tebakan (CORE_POS-004).
 */
@Injectable()
export class TaxSettingsRepository {
  async forOutlet(tx: Tx, outletId: string): Promise<TaxSettingsSnapshot> {
    const [row] = await tx
      .select({
        priceIncludesTax: t.priceIncludesTax,
        taxBp: t.taxBp,
        scBp: t.scBp,
        scBase: t.scBase,
        taxOnServiceCharge: t.taxOnServiceCharge,
        cashRoundingMode: t.cashRoundingMode,
        cashRoundingUnit: t.cashRoundingUnit,
        version: t.version,
      })
      .from(t)
      .where(eq(t.outletId, outletId));
    if (!row) throw outletNotReady();
    // CHECK di DB = rentang kontrak; parse menyempitkan tipe (cashRoundingUnit 100|500|1000) dan menjaga drift.
    return TaxSettingsSnapshotSchema.parse(row);
  }
}
