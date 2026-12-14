// CORE_CATALOG-002 AC1 bagian facade: `CoreCatalog.pricesAt(tx, outletId, version)` — versi kini dari tabel hidup,
// versi lama dari `price_snapshot` (bigint Rupiah), versi tak dikenal / outlet tenant lain → `null`.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { variant } from '../src/modules/core-catalog/infra/schema.js';
import { I, startCatalogCsvHarness } from './catalog-csv-support.js';
import type { CatalogCsvHarness } from './catalog-csv-support.js';
import { seedSusu } from './catalog-modifier-support.js';

let x: CatalogCsvHarness;

beforeAll(async () => {
  x = await startCatalogCsvHarness();
  await seedSusu(x.admin);
});
afterAll(async () => {
  await x.stop();
});

describe('CORE_CATALOG-002 · CoreCatalog.pricesAt', () => {
  it('tanpa baris catalog_version = versi 1 (live); setelah bump + ubah harga: v1 snapshot, v2 live, v3/0/tenant B null', async () => {
    const v1Before = await x.asTenant(I.tenant.A, (tx) =>
      CoreCatalog.pricesAt(tx, I.outlet.A_SNP, 1),
    );
    expect(v1Before?.variants[I.catalogA.large]?.price).toBe(38_000n);
    expect(
      Object.values(v1Before?.options ?? {}).find((o) => o.name === 'Oat Milk')?.priceDelta,
    ).toBe(8_000n);
    // Outlet tenant B tidak boleh melihat harga tenant A walau versi 1 belum punya baris catalog_version.
    expect(
      await x.asTenant(I.tenant.A, (tx) => CoreCatalog.pricesAt(tx, I.outlet.B_SNP, 1)),
    ).toBeNull();

    await x.asTenant(I.tenant.A, async (tx) => {
      await CoreCatalog.bumpVersionOnce(tx, 'csv_import');
      await tx.update(variant).set({ basePrice: 39_000n }).where(eq(variant.id, I.catalogA.large));
    });

    const snapV1 = await x.asTenant(I.tenant.A, (tx) =>
      CoreCatalog.pricesAt(tx, I.outlet.A_SNP, 1),
    );
    const liveV2 = await x.asTenant(I.tenant.A, (tx) =>
      CoreCatalog.pricesAt(tx, I.outlet.A_SNP, 2),
    );
    expect(snapV1?.variants[I.catalogA.large]?.price).toBe(38_000n);
    expect(liveV2?.variants[I.catalogA.large]?.price).toBe(39_000n);
    expect(
      await x.asTenant(I.tenant.A, (tx) => CoreCatalog.pricesAt(tx, I.outlet.A_SNP, 3)),
    ).toBeNull();
    expect(
      await x.asTenant(I.tenant.A, (tx) => CoreCatalog.pricesAt(tx, I.outlet.A_SNP, 0)),
    ).toBeNull();
    expect(
      await x.asTenant(I.tenant.A, (tx) => CoreCatalog.pricesAt(tx, 'not-a-uuid', 1)),
    ).toBeNull();
  });
});
