import { and, eq } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { CoreIam } from '../../core-iam/index.js';
import { PriceSnapshotPricesSchema } from '../domain/price-snapshot.js';
import type { PriceSnapshotPrices } from '../domain/price-snapshot.js';
import { catalogVersion, priceSnapshot } from '../infra/schema.js';
import { currentPrices } from './catalog-version.js';

/**
 * `CoreCatalog.pricesAt(tx, outletId, version)` (CORE_CATALOG-002): harga efektif outlet pada satu versi katalog, untuk
 * hitung ulang order offline (F1-OFF). Versi berjalan dihitung dari katalog kini (snapshot hanya menyimpan versi yang
 * sudah digantikan, ADR-003 #2); versi lama dari `price_snapshot`; versi di atas versi berjalan, < 1, bukan bilangan
 * bulat, atau outlet yang bukan milik tenant konteks `tx` → `null`. Outlet tanpa baris `catalog_version` ada di versi 1.
 */
export async function pricesAt(
  tx: Tx,
  outletId: string,
  version: number,
): Promise<PriceSnapshotPrices | null> {
  if (!Number.isInteger(version) || version < 1) return null;
  if (!(await CoreIam.outletIdsOfTenant(tx)).includes(outletId)) return null;
  const [row] = await tx
    .select({ version: catalogVersion.version })
    .from(catalogVersion)
    .where(eq(catalogVersion.outletId, outletId));
  const current = row?.version ?? 1;
  if (version > current) return null;
  if (version === current) return currentPrices(tx);
  const [snap] = await tx
    .select({ prices: priceSnapshot.prices })
    .from(priceSnapshot)
    .where(and(eq(priceSnapshot.outletId, outletId), eq(priceSnapshot.catalogVersion, version)));
  return snap ? PriceSnapshotPricesSchema.parse(snap.prices) : null;
}
