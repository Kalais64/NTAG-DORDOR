// CORE_CATALOG-002 AC4 (`catalog-csv.tenant-isolation`, `catalog-csv.security`): isolasi tenant, injeksi formula,
// `{scope:'tenant'}` (Manager per outlet → 403), dua impor paralel diserialkan (versi naik 2×).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  I,
  andi,
  col,
  errorOf,
  menuRow,
  mila,
  rina,
  rowsOf,
  rowsToCsv,
  startCsvHarness,
  summaryOf,
  trailOf,
} from './catalog-csv-support.js';
import type { CsvHarness } from './catalog-csv-support.js';

let x: CsvHarness;
beforeAll(async () => {
  x = await startCsvHarness();
});
afterAll(async () => {
  await x.stop();
});

const price = async (tenant: string, sku: string) =>
  (
    await x.admin.query<{ base_price: string }>(
      `select base_price::text from catalog.variant where tenant_id = $1 and sku = $2`,
      [tenant, sku],
    )
  ).rows[0]?.base_price;

describe('CORE_CATALOG-002 AC4 (catalog-csv.tenant-isolation)', () => {
  it('ekspor A tidak memuat baris B dan sebaliknya', async () => {
    const a = (await x.exportMenu(rina)).body;
    const b = (await x.exportMenu(andi)).body;
    expect(a).toContain('AREN-M');
    expect(a).not.toContain('AMER');
    expect(b).toContain('AMER-M');
    expect(b).not.toContain('AREN');
  });

  it('sku varian tenant B di file tenant A → SKU_NOT_FOUND; varian B tidak berubah, tanpa tulisan', async () => {
    const rows = rowsOf((await x.exportMenu(rina)).body);
    rows.push(menuRow('Kopi', 'Iced Americano', 'Medium', '1', { sku: 'AMER-M' }));
    const res = await x.importMenu(rina, rowsToCsv(rows));
    expect(errorOf(res)).toEqual([422, 'CSV_INVALID']);
    expect(res.body).toContain('SKU_NOT_FOUND');
    expect(await price(I.tenant.B, 'AMER-M')).toBe('28000');
    expect(await trailOf(x.admin, I.tenant.B)).toEqual({
      versions: null,
      snaps: 0,
      events: 0,
      audits: 0,
    });
    expect(await trailOf(x.admin, I.tenant.A)).toEqual({
      versions: null,
      snaps: 0,
      events: 0,
      audits: 0,
    });
  });

  it('impor B hanya mengubah B: versi A tetap', async () => {
    const rows = rowsOf((await x.exportMenu(andi)).body);
    const row = rows.find((r) => r[col('sku')] === 'AMER-M');
    if (row) row[col('base_price')] = '29000';
    expect(summaryOf(await x.importMenu(andi, rowsToCsv(rows))).summary).toMatchObject({
      updated: 1,
    });
    expect(await price(I.tenant.B, 'AMER-M')).toBe('29000');
    expect(await price(I.tenant.A, 'AREN-M')).toBe('32000');
    expect((await trailOf(x.admin, I.tenant.A)).versions).toBeNull();
    expect(Object.values((await trailOf(x.admin, I.tenant.B)).versions ?? {})).toEqual(
      expect.arrayContaining([2]),
    );
  });
});

describe('CORE_CATALOG-002 AC4 (catalog-csv.security)', () => {
  it('nama `=HYPERLINK("x")` diekspor sebagai `\'=HYPERLINK("x")` dan diimpor kembali tanpa awalan (unchanged)', async () => {
    const evil = '=HYPERLINK("x")';
    await x.admin.query(`update catalog.variant set name = $1 where id = $2`, [
      evil,
      I.catalogA.large,
    ]);
    for (const delimiter of ['comma', 'semicolon'] as const) {
      const res = await x.exportMenu(rina, delimiter);
      expect(res.body).toContain(`"'=HYPERLINK(""x"")"`);
      const imported = await x.importMenu(rina, res.body);
      expect(summaryOf(imported).summary).toEqual({
        created: 0,
        updated: 0,
        archived: 0,
        unchanged: 2,
      });
    }
    const { rows } = await x.admin.query<{ name: string }>(
      `select name from catalog.variant where id = $1`,
      [I.catalogA.large],
    );
    expect(rows[0]?.name).toBe(evil);
    await x.admin.query(`update catalog.variant set name = 'Large' where id = $1`, [
      I.catalogA.large,
    ]);
  });

  it('Mila (Manager per outlet, catalog.manage hanya di SNP) → 403 FORBIDDEN untuk ekspor dan impor', async () => {
    const exported = (await x.exportMenu(rina)).body;
    expect(errorOf(await x.exportMenu(mila))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await x.importMenu(mila, exported))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await x.importMenu(mila, exported, true))).toEqual([403, 'FORBIDDEN']);
  });

  it('tanpa token → 401', async () => {
    const res = await x.app
      .getHttpAdapter()
      .getInstance()
      .inject({ method: 'GET', url: '/api/catalog/export/menu.csv' });
    expect(res.statusCode).toBe(401);
  });

  it('dua impor paralel diserialkan: keduanya diterapkan, versi A naik 2× (1 → 3), 2 snapshot per outlet', async () => {
    const base = rowsOf((await x.exportMenu(rina)).body);
    const only = (sku: string, value: string) => {
      const row = base.find((r) => r[col('sku')] === sku);
      if (!row) throw new Error(sku);
      return rowsToCsv([base[0] ?? [], row.map((c, i) => (i === col('base_price') ? value : c))]);
    };
    const [r1, r2] = await Promise.all([
      x.importMenu(rina, only('AREN-L', '40000')),
      x.importMenu(rina, only('AREN-M', '33000')),
    ]);
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    expect([summaryOf(r1).summary.updated, summaryOf(r2).summary.updated]).toEqual([1, 1]);
    expect(await price(I.tenant.A, 'AREN-L')).toBe('40000');
    expect(await price(I.tenant.A, 'AREN-M')).toBe('33000');
    const t = await trailOf(x.admin, I.tenant.A);
    expect(t.versions).toEqual({ [I.outlet.A_SNP]: 3, [I.outlet.A_KMG]: 3 });
    expect(t).toMatchObject({ snaps: 4, events: 4 });
  });
});
