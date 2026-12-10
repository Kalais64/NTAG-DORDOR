import { Injectable } from '@nestjs/common';
import { OutletTaxSettingsSchema, TaxSettingsSnapshotSchema } from '@seduhin/contracts';
import type { OutletTaxSettings, TaxSettingsSnapshot } from '@seduhin/contracts';
import { and, eq, sql } from 'drizzle-orm';

import { ApiException } from '../../../platform/http/api-exception.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { outletTaxSettings as t, taxSettingsHistory as h } from './schema.js';

/** Setelan bawaan outlet belum dibuat (CORE_POS-004): gagal tertutup, tanpa nilai tebakan. */
export const outletNotReady = () =>
  new ApiException('OUTLET_NOT_READY', 'Outlet belum siap: setelan bawaan belum dibuat');

const columns = {
  priceIncludesTax: t.priceIncludesTax,
  taxBp: t.taxBp,
  scBp: t.scBp,
  scBase: t.scBase,
  taxOnServiceCharge: t.taxOnServiceCharge,
  cashRoundingMode: t.cashRoundingMode,
  cashRoundingUnit: t.cashRoundingUnit,
  version: t.version,
};

/** Baris setelan kini + id (entity audit). */
export type StoredTaxSettings = TaxSettingsSnapshot & { id: string };
/** Tanpa `id` (skema `z.object` membuang kunci asing). */
const snapshotOf = (s: StoredTaxSettings): TaxSettingsSnapshot =>
  TaxSettingsSnapshotSchema.parse(s);

/**
 * Baca/tulis `pos.outlet_tax_settings` (satu per outlet) + `pos.tax_settings_history` di transaksi pemanggil; tenant
 * dari RLS `tx`. Baris belum ada (handler `OutletCreated` belum jalan) → 409 `OUTLET_NOT_READY`, gagal tertutup.
 */
@Injectable()
export class TaxSettingsRepository {
  async forOutlet(tx: Tx, outletId: string): Promise<TaxSettingsSnapshot> {
    return snapshotOf(await this.current(tx, outletId, 'none'));
  }

  /** Setelan kini; `lock` = kunci baris (`update` menserialkan PUT, `share` untuk `taxSettingsAt`). */
  async current(
    tx: Tx,
    outletId: string,
    lock: 'none' | 'share' | 'update',
  ): Promise<StoredTaxSettings> {
    const q = tx
      .select({ id: t.id, ...columns })
      .from(t)
      .where(eq(t.outletId, outletId));
    const [row] = await (lock === 'none' ? q : q.for(lock));
    if (!row) throw outletNotReady();
    // CHECK di DB = rentang kontrak; parse menyempitkan tipe (cashRoundingUnit 100|500|1000) dan menjaga drift.
    return { id: row.id, ...TaxSettingsSnapshotSchema.parse(row) };
  }

  /**
   * `taxSettingsAt(tx, outletId, version)` (ERD §3, ADR-003 Am. 1): versi kini → `outlet_tax_settings` (dikunci
   * `FOR SHARE`), versi lama → `tax_settings_history`, versi tak dikenal → setelan kini.
   */
  async taxSettingsAt(tx: Tx, outletId: string, version: number): Promise<TaxSettingsSnapshot> {
    const now = snapshotOf(await this.current(tx, outletId, 'share'));
    if (version === now.version) return now;
    const [old] = await tx
      .select({ settings: h.settings })
      .from(h)
      .where(and(eq(h.outletId, outletId), eq(h.version, version)));
    return old ? { ...OutletTaxSettingsSchema.parse(old.settings), version } : now;
  }

  /** Kunci optimistik: 0 baris = versi sudah berubah. Versi naik satu; riwayat ditulis pemanggil. */
  async updateIfVersion(
    tx: Tx,
    outletId: string,
    version: number,
    settings: OutletTaxSettings,
  ): Promise<number | undefined> {
    const [row] = await tx
      .update(t)
      .set({ ...settings, version: sql`${t.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(t.outletId, outletId), eq(t.version, version)))
      .returning({ version: t.version });
    return row?.version;
  }

  /** Versi yang digantikan (append-only; tulis ulang versi yang sama diabaikan). */
  async appendHistory(
    tx: Tx,
    outletId: string,
    version: number,
    settings: OutletTaxSettings,
  ): Promise<void> {
    await tx
      .insert(h)
      .values({ tenantId: sql`platform.current_tenant_id()`, outletId, version, settings })
      .onConflictDoNothing({ target: [h.tenantId, h.outletId, h.version] });
  }
}
