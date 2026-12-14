// CORE_CATALOG-002 AC1 (`catalog-csv.menu.roundtrip`): ekspor → impor apa adanya (unchanged), lalu ubah harga + baris baru
// berpemisah `;`: versi, snapshot harga, event, audit, `pricesAt`, `GET /pos/catalog`. Postgres asli, role app + RLS.
import { createHash } from 'node:crypto';

import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { PosCatalogResponseSchema } from '@seduhin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { TokenService } from '../src/platform/auth/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { audits } from './catalog-modifier-support.js';
import {
  col,
  menuRow,
  rina,
  rowsOf,
  rowsToCsv,
  startCsvHarness,
  summaryOf,
  trailOf,
} from './catalog-csv-support.js';
import type { CsvHarness } from './catalog-csv-support.js';

const I = E1_IDS;
let x: CsvHarness;
beforeAll(async () => {
  x = await startCsvHarness();
});
afterAll(async () => {
  await x.stop();
});

const prices = (outlet: string, version: number) =>
  x.h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) => CoreCatalog.pricesAt(tx, outlet, version));
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('CORE_CATALOG-002 AC1 (catalog-csv.menu.roundtrip)', () => {
  it('ekspor: BOM + CRLF, hanya katalog tenant A, kolom BR-02-13', async () => {
    const res = await x.exportMenu(rina);
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-type'])).toContain('text/csv; charset=utf-8');
    expect(String(res.headers['content-disposition'])).toContain('menu.csv');
    expect(res.body.startsWith('﻿sku,category,product,variant,base_price')).toBe(true);
    expect(res.body).toContain('\r\n');
    const rows = rowsOf(res.body);
    expect(rows).toHaveLength(3);
    expect(
      rows
        .slice(1)
        .map((r) => [
          r[col('sku')],
          r[col('variant')],
          r[col('base_price')],
          r[col('is_default_variant')],
        ]),
    ).toEqual([
      ['AREN-M', 'Medium', '32000', 'ya'],
      ['AREN-L', 'Large', '38000', 'tidak'],
    ]);
    expect(res.body).not.toContain('Americano');
  });

  it('impor apa adanya → 200 semua unchanged; versi, snapshot, event, audit tidak berubah', async () => {
    const exported = (await x.exportMenu(rina)).body;
    const res = await x.importMenu(rina, exported);
    expect(res.statusCode).toBe(200);
    expect(summaryOf(res)).toEqual({
      applied: true,
      summary: { created: 0, updated: 0, archived: 0, unchanged: 2 },
    });
    expect(await trailOf(x.admin, I.tenant.A)).toEqual({
      versions: null,
      snaps: 0,
      events: 0,
      audits: 0,
    });
  });

  it('harga Large 39.000 + baris baru (berpemisah `;`) → updated 1, created 1; versi +1, 2 snapshot, 2 event, audit', async () => {
    const rows = rowsOf((await x.exportMenu(rina, 'semicolon')).body);
    const large = rows.find((r) => r[col('sku')] === 'AREN-L');
    if (!large) throw new Error('Large tidak ada di ekspor');
    large[col('base_price')] = '39.000';
    rows.push(menuRow('Kopi', 'Es Kopi Susu', 'Regular', '25000'));
    const file = rowsToCsv(rows, ';');

    const dry = await x.importMenu(rina, file, true);
    expect(summaryOf(dry)).toEqual({
      applied: false,
      summary: { created: 1, updated: 1, archived: 0, unchanged: 1 },
    });
    expect(await trailOf(x.admin, I.tenant.A)).toEqual({
      versions: null,
      snaps: 0,
      events: 0,
      audits: 0,
    });

    const res = await x.importMenu(rina, file);
    expect(res.statusCode).toBe(200);
    expect(summaryOf(res)).toEqual({
      applied: true,
      summary: { created: 1, updated: 1, archived: 0, unchanged: 1 },
    });

    const t = await trailOf(x.admin, I.tenant.A);
    expect(t.versions).toEqual({ [I.outlet.A_SNP]: 2, [I.outlet.A_KMG]: 2 });
    expect(t).toMatchObject({ snaps: 2, events: 2 });

    const { rows: ev } = await x.admin.query<{ payload: { reason: string } }>(
      `select payload from platform.outbox_event where tenant_id = $1 and type = 'CatalogChanged'`,
      [I.tenant.A],
    );
    expect(ev.map((e) => e.payload.reason)).toEqual(['csv_import', 'csv_import']);
    const { rows: snaps } = await x.admin.query<{
      catalog_version: number;
      prices: { variants: Record<string, { price: number }> };
    }>(`select catalog_version, prices from catalog.price_snapshot where tenant_id = $1`, [
      I.tenant.A,
    ]);
    expect(
      snaps.map((s) => [s.catalog_version, s.prices.variants[I.catalogA.large]?.price]),
    ).toEqual([
      [1, 38_000],
      [1, 38_000],
    ]);

    const upd = await audits(x.admin, I.tenant.A, 'catalog.variant.update');
    const priceAudit = upd.find((a) => a.entity_id === I.catalogA.large);
    expect(priceAudit?.before).toMatchObject({ sku: 'AREN-L', basePrice: 38_000 });
    expect(priceAudit?.after).toMatchObject({ sku: 'AREN-L', basePrice: 39_000 });
    const created = upd.find((a) => a.entity_id !== I.catalogA.large);
    expect(created?.before).toBeNull();
    expect(created?.after).toMatchObject({ name: 'Regular', basePrice: 25_000 });
    expect((created?.after as { sku: string }).sku).toMatch(/^V[A-Z2-7]{6}$/);
    const imp = await audits(x.admin, I.tenant.A, 'catalog.import');
    expect(imp).toHaveLength(1);
    expect(imp[0]?.entity_id).toBe(sha(file));
    expect(imp[0]?.after).toMatchObject({
      file: 'menu',
      created: 1,
      updated: 1,
      archived: 0,
      unchanged: 1,
      sha256: sha(file),
    });
  });

  it('pricesAt: v → Large 38.000, v+1 → 39.000 + item baru, versi tak dikenal → null', async () => {
    const old = await prices(I.outlet.A_SNP, 1);
    expect(old?.variants[I.catalogA.large]?.price).toBe(38_000n);
    expect(Object.keys(old?.variants ?? {})).toHaveLength(2);
    const now = await prices(I.outlet.A_SNP, 2);
    expect(now?.variants[I.catalogA.large]?.price).toBe(39_000n);
    expect(
      Object.values(now?.variants ?? {})
        .map((v) => v.name)
        .sort(),
    ).toEqual(['Large', 'Medium', 'Regular']);
    expect(await prices(I.outlet.A_SNP, 3)).toBeNull();
    expect(await prices(I.outlet.A_SNP, 0)).toBeNull();
    expect(await prices(I.outlet.B_SNP, 1)).toBeNull(); // outlet tenant lain
  });

  it('GET /pos/catalog memuat item baru', async () => {
    const tokens = x.app.get(TokenService);
    const { token } = await tokens.signAccess({
      tid: I.tenant.A,
      oid: I.outlet.A_SNP,
      did: I.device.A_SNP_K1,
      sub: I.user.Sari,
      ver: 1,
    });
    const res = await x.app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: 'GET',
        url: '/api/pos/catalog',
        headers: { authorization: `Bearer ${token}` },
      });
    expect(res.statusCode).toBe(200);
    const menu = PosCatalogResponseSchema.parse(res.json());
    expect(menu.products.map((p) => p.name)).toContain('Es Kopi Susu');
    expect(
      menu.products.find((p) => p.name === 'Aren Palm Latte')?.variants.map((v) => v.price),
    ).toContain(39_000n);
  });

  it('impor unchanged dan impor 422 setelahnya tidak menambah snapshot/versi', async () => {
    const before = await trailOf(x.admin, I.tenant.A);
    const exported = (await x.exportMenu(rina)).body;
    expect(summaryOf(await x.importMenu(rina, exported)).summary).toMatchObject({
      created: 0,
      updated: 0,
      archived: 0,
    });
    const rows = rowsOf(exported);
    rows.push(menuRow('Kopi', 'Rusak', 'X', '32.5'));
    expect((await x.importMenu(rina, rowsToCsv(rows))).statusCode).toBe(422);
    expect(await trailOf(x.admin, I.tenant.A)).toEqual(before);
  });
});
