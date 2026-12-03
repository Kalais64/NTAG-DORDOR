import { Injectable } from '@nestjs/common';
import { TaxSettingsSnapshotSchema } from '@seduhin/contracts';
import type { TaxSettingsSnapshot } from '@seduhin/contracts';
import { eq } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { outletTaxSettings as t } from './schema.js';

/**
 * Outlet belum punya baris `outlet_tax_settings` (provisioning/seed belum jalan). Gagal tertutup: POS tidak boleh
 * menghitung pajak dengan nilai tebakan, jadi dipetakan ke 500 INTERNAL, bukan default diam-diam.
 */
export class TaxSettingsNotFoundError extends Error {
  override readonly name = 'TaxSettingsNotFoundError';
  constructor(readonly outletId: string) {
    super(`outlet_tax_settings untuk outlet ${outletId} tidak ada`);
  }
}

/** Baca `pos.outlet_tax_settings` (satu per outlet) di transaksi pemanggil; tenant dari RLS `tx`. */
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
    if (!row) throw new TaxSettingsNotFoundError(outletId);
    // CHECK di DB = rentang kontrak; parse menyempitkan tipe (cashRoundingUnit 100|500|1000) dan menjaga drift.
    return TaxSettingsSnapshotSchema.parse(row);
  }
}
