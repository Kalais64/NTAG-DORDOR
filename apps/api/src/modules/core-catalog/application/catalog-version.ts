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
const BUMPED = 'app.catalog_bumped';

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
    .innerJoin(product, and(eq(product.tenantId, variant.tenantId), eq(product.id, variant.productId)))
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
 * `CoreCatalog.bumpVersionOnce(tx, reason)`: satu-satunya jalur naik `catalog_version` (BR-02-11, ADR-003 #2),
 * dipanggil penulis katalog sebelum tulisan pertama. Sekali per transaksi (`reason` = panggilan pertama): semua outlet
 * tenant (semua status) naik +1, versi lama disalin ke `price_snapshot`, satu `CatalogChanged@1` per outlet.
 */
export async function bumpVersionOnce(tx: Tx, reason: CatalogChangeReason): Promise<void> {
  const flag = await tx.execute<{ v: string | null }>(sql`select current_setting(${BUMPED}, true) as v`);
  if (flag.rows[0]?.v === '1') return;
  await lockCatalogWrite(tx);
  const outletIds = await CoreIam.outletIdsOfTenant(tx);
  if (outletIds.length > 0) {
    await tx
      .insert(catalogVersion)
      .values(outletIds.map((outletId) => ({ tenantId: TENANT, outletId })))
      .onConflictDoNothing();
    const bumped = await tx
      .update(catalogVersion)
      .set({ version: sql`${catalogVersion.version} + 1`, updatedAt: sql`now()` })
      .where(inArray(catalogVersion.outletId, outletIds))
      .returning({ outletId: catalogVersion.outletId, version: catalogVersion.version });
    const prices = z.encode(PriceSnapshotPricesSchema, await currentPrices(tx));
    await tx
      .insert(priceSnapshot)
      .values(
        bumped.map((b) => ({
          id: uuidv7(),
          tenantId: TENANT,
          outletId: b.outletId,
          catalogVersion: b.version - 1,
          prices,
        })),
      )
      .onConflictDoNothing();
    for (const outletId of outletIds)
      await outbox.add(tx, { ...CATALOG_CHANGED, payload: { outletId, reason } }, { outletId });
  }
  await tx.execute(sql`select set_config(${BUMPED}, '1', true)`);
}
