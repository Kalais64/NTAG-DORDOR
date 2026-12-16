import { CATALOG_CHANGED } from '@seduhin/contracts';
import type { CatalogChangeReason } from '@seduhin/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { uuidv7 } from '../../../platform/db/uuidv7.js';
import { outbox } from '../../../platform/outbox/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { CoreIam } from '../../core-iam/index.js';
import { PriceSnapshotPricesSchema } from '../domain/price-snapshot.js';
import type { PriceSnapshotPrices } from '../domain/price-snapshot.js';
import {
  catalogVersion,
  category,
  modifierGroup,
  modifierOption,
  priceSnapshot,
  product,
  variant,
} from '../infra/schema.js';

const TENANT = sql`platform.current_tenant_id()`;
/** Transaksi yang sudah menaikkan versi (objek `tx` per transaksi `withTenant`; rollback = objek dibuang). */
const bumped = new WeakSet<object>();

/**
 * Kunci penulis katalog `catalog.write:<tenant>` (re-entrant dalam transaksi): setiap penulis katalog (ModifierWriter,
 * impor CSV) mengambilnya sebelum membaca ulang, sehingga kunci baris versi & data katalog tidak saling menunggu.
 */
export async function lockCatalogWrite(tx: Tx): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('catalog.write:' || ${TENANT}::text, 0))`,
  );
}

/** Harga efektif tenant kini (semua varian & opsi, termasuk yang `archived`). */
async function currentPrices(tx: Tx): Promise<PriceSnapshotPrices> {
  const active = (...s: { status: unknown }[]) =>
    sql<'active' | 'archived'>`case when ${sql.join(
      s.map((x) => sql`${x.status} = 'active'`),
      sql` and `,
    )} then 'active' else 'archived' end`;
  const variants = await tx
    .select({
      id: variant.id,
      price: variant.basePrice,
      taxable: product.taxable,
      productId: product.id,
      name: variant.name,
      status: active(variant, product, category),
    })
    .from(variant)
    .innerJoin(
      product,
      and(eq(product.tenantId, variant.tenantId), eq(product.id, variant.productId)),
    )
    .innerJoin(
      category,
      and(eq(category.tenantId, product.tenantId), eq(category.id, product.categoryId)),
    );
  const options = await tx
    .select({
      id: modifierOption.id,
      priceDelta: modifierOption.priceDelta,
      name: modifierOption.name,
      status: active(modifierOption, modifierGroup),
    })
    .from(modifierOption)
    .innerJoin(
      modifierGroup,
      and(
        eq(modifierGroup.tenantId, modifierOption.tenantId),
        eq(modifierGroup.id, modifierOption.groupId),
      ),
    );
  return {
    variants: Object.fromEntries(variants.map(({ id, ...v }) => [id, v])),
    options: Object.fromEntries(options.map(({ id, ...o }) => [id, o])),
  };
}

/**
 * `CoreCatalog.currentVersion(tx, outletId)` (CORE_POS-007): `catalog_version` outlet kini, default 1 (baris dibuat
 * lazy oleh `bumpVersionOnce`). Tanpa kunci: hanya label kesegaran untuk `GET /pos/catalog` & 409 `PRICE_CHANGED`.
 */
export async function currentVersion(tx: Tx, outletId: string): Promise<number> {
  const [row] = await tx
    .select({ version: catalogVersion.version })
    .from(catalogVersion)
    .where(eq(catalogVersion.outletId, outletId));
  return row?.version ?? 1;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Harga efektif outlet pada versi `version` (CORE_CATALOG-002, ERD §3–4): `FOR SHARE` + live / `price_snapshot` / `null`. */
export async function pricesAt(
  tx: Tx,
  outletId: string,
  version: number,
): Promise<PriceSnapshotPrices | null> {
  if (!UUID.test(outletId) || !Number.isInteger(version) || version < 1) return null;
  const [row] = await tx
    .select({ version: catalogVersion.version })
    .from(catalogVersion)
    .where(eq(catalogVersion.outletId, outletId))
    .for('share');
  const currentVersion = row
    ? row.version
    : (await CoreIam.outletIdsOfTenant(tx)).includes(outletId)
      ? 1
      : 0;
  if (currentVersion === 0 || version > currentVersion) return null;
  if (version === currentVersion) return currentPrices(tx);
  const [snap] = await tx
    .select({ prices: priceSnapshot.prices })
    .from(priceSnapshot)
    .where(and(eq(priceSnapshot.outletId, outletId), eq(priceSnapshot.catalogVersion, version)));
  return snap ? PriceSnapshotPricesSchema.parse(snap.prices) : null;
}

/**
 * `CoreCatalog.bumpVersionOnce(tx, reason)`: satu-satunya jalur naik `catalog_version` (BR-02-11, ADR-003 #2),
 * dipanggil penulis katalog sebelum tulisan pertama. Sekali per transaksi (`reason` = panggilan pertama): semua outlet
 * tenant (semua status) naik +1, versi lama disalin ke `price_snapshot`, satu `CatalogChanged@1` per outlet.
 *
 * Penanda "sudah naik" = objek `tx` transaksi akar `withTenant`. Savepoint bersarang (`tx.transaction(...)`) memberi
 * objek tx LAIN: memanggil fungsi ini di dalam savepoint lalu di tx akar akan menaikkan versi dua kali, dan rollback
 * savepoint meninggalkan penanda pada objek yang sudah dibuang. Bila kelak penulis katalog memakai savepoint,
 * panggil `bumpVersionOnce(rootTx)` di luar savepoint (atau pasang penanda ke tx akar) sebelum masuk savepoint.
 * Snapshot append-only: bentrok UNIQUE(tenant, outlet, versi) = invarian rusak → galat, transaksi batal.
 */
export async function bumpVersionOnce(tx: Tx, reason: CatalogChangeReason): Promise<void> {
  if (bumped.has(tx)) return;
  await lockCatalogWrite(tx);
  const outletIds = await CoreIam.outletIdsOfTenant(tx);
  if (outletIds.length > 0) {
    await tx
      .insert(catalogVersion)
      .values(outletIds.map((outletId) => ({ tenantId: TENANT, outletId })))
      .onConflictDoNothing();
    const rows = await tx
      .update(catalogVersion)
      .set({ version: sql`${catalogVersion.version} + 1`, updatedAt: sql`now()` })
      .where(inArray(catalogVersion.outletId, outletIds))
      .returning({ outletId: catalogVersion.outletId, version: catalogVersion.version });
    const prices = z.encode(PriceSnapshotPricesSchema, await currentPrices(tx));
    await tx.insert(priceSnapshot).values(
      rows.map((b) => ({
        id: uuidv7(),
        tenantId: TENANT,
        outletId: b.outletId,
        catalogVersion: b.version - 1,
        prices,
      })),
    );
    for (const outletId of outletIds)
      await outbox.add(tx, { ...CATALOG_CHANGED, payload: { outletId, reason } }, { outletId });
  }
  bumped.add(tx);
}
