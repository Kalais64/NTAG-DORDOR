// CORE_CATALOG-002 PR 3/3: AC1 (menu roundtrip, harga, sku baru, versi, snapshot, pricesAt, POS, order lama),
// AC2 (validasi 422/400/413, dryRun), AC4 (isolasi tenant, formula roundtrip, Mila 403, paralel lock).
import {
  ApiErrorSchema,
  CSV_MAX_BYTES,
  CatalogImportResponseSchema,
  MENU_CSV_COLUMNS,
  parseCsv,
  toCsv,
} from '@seduhin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import {
  I,
  andi,
  brandManager,
  errCode,
  mila,
  rina,
  startCatalogCsvHarness,
} from './catalog-csv-support.js';
import type { CatalogCsvHarness } from './catalog-csv-support.js';

let x: CatalogCsvHarness;
const SKU_RE = /^V[A-Z2-7]{6}$/;

beforeAll(async () => {
  x = await startCatalogCsvHarness();
});
afterAll(async () => {
  await x.stop();
});

const parseErr = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json());
const menuCsv = (rows: string[][], delimiter: 'comma' | 'semicolon' = 'comma') =>
  toCsv([MENU_CSV_COLUMNS, ...rows], delimiter);

describe('CORE_CATALOG-002 PR 3/3 · impor menu.csv (AC1, AC2, AC4)', () => {
  it('AC1 catalog-csv.menu.roundtrip: ekspor→impor unchanged, lalu edit harga + item baru (;) → versi+1, snapshot, pricesAt, POS, order lama utuh', async () => {
    // Buat satu order historis Large Rp38.000 sebelum impor untuk memastikan tidak berubah (BR-02-4).
    const orderId = uuidv7();
    const orderLineId = uuidv7();
    await x.admin.query(
      `insert into pos."order" (id, tenant_id, outlet_id, receipt_no, device_id, cashier_user_id,
        service_type, status, business_date, price_includes_tax, tax_bp, sc_bp, sc_base,
        tax_on_service_charge, cash_rounding_mode, cash_rounding_unit, tax_settings_version)
       values ($1, $2, $3, 'SNP-K1-0001', $4, $5, 'take_away', 'paid', '2026-12-14',
        false, 1000, 0, 'after_discount', true, 'none', 100, 1)`,
      [orderId, I.tenant.A, I.outlet.A_SNP, I.device.A_SNP_K1, I.user.Sari],
    );
    await x.admin.query(
      `insert into pos.order_line (id, tenant_id, outlet_id, order_id, line_no, variant_id, product_id,
        name_snapshot, variant_name_snapshot, unit_price, qty, taxable, gross_amount, net_amount)
       values ($1, $2, $3, $4, 1, $5, $6, 'Aren Palm Latte', 'Large', 38000, 1, true, 38000, 38000)`,
      [orderLineId, I.tenant.A, I.outlet.A_SNP, orderId, I.catalogA.large, I.catalogA.arenLatte],
    );

    // 1. Ekspor → impor apa adanya → 200 semua unchanged, tanpa versi/snapshot/event/audit.
    const exported = await x.get(rina, '/catalog/export/menu.csv');
    expect(exported.statusCode).toBe(200);
    const same = await x.postCsv(rina, '/catalog/import/menu', exported.body);
    expect(same.statusCode).toBe(200);
    expect(CatalogImportResponseSchema.parse(same.json())).toEqual({
      applied: false,
      summary: { created: 0, updated: 0, archived: 0, unchanged: 2 },
    });
    expect(await x.versions(I.tenant.A)).toEqual({});
    expect(await x.snapshots(I.tenant.A)).toHaveLength(0);
    expect(await x.events(I.tenant.A)).toHaveLength(0);
    expect(await x.audits(I.tenant.A, 'catalog.import')).toHaveLength(0);

    // 2. Ubah harga Large → "39.000", tambah baris baru tanpa sku, pemisah ";".
    const parsed = parseCsv(exported.body);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const editedRows = parsed.rows.map((r) => [...r.cells]);
    const largeRow = editedRows.find((r) => r[0] === 'AREN-L');
    expect(largeRow).toBeDefined();
    if (largeRow) largeRow[4] = '39.000';
    editedRows.push([
      '',
      'Kopi',
      'Es Kopi Susu',
      'Regular',
      '25000',
      '',
      'ya',
      'ya',
      '',
      '1',
      'active',
    ]);
    const semiCsv = menuCsv(editedRows, 'semicolon');

    const res = await x.postCsv(rina, '/catalog/import/menu', semiCsv);
    expect(res.statusCode).toBe(200);
    expect(CatalogImportResponseSchema.parse(res.json())).toEqual({
      applied: true,
      summary: { created: 1, updated: 1, archived: 0, unchanged: 1 },
    });

    // SKU baru berawalan V + 6 base32; versi SNP & KMG naik 1→2; 2 CatalogChanged@1; 2 price_snapshot v1.
    const { rows: newVars } = await x.admin.query<{ id: string; sku: string; is_default: boolean }>(
      `select id, sku, is_default from catalog.variant where tenant_id = $1 and name = 'Regular'`,
      [I.tenant.A],
    );
    expect(newVars).toHaveLength(1);
    expect(newVars[0]?.sku).toMatch(SKU_RE);
    expect(newVars[0]?.is_default).toBe(true); // kosong → otomatis varian aktif pertama

    expect(await x.versions(I.tenant.A)).toEqual({ [I.outlet.A_SNP]: 2, [I.outlet.A_KMG]: 2 });
    const events = await x.events(I.tenant.A);
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.payload)).toEqual(
      expect.arrayContaining([
        { outletId: I.outlet.A_SNP, reason: 'csv_import' },
        { outletId: I.outlet.A_KMG, reason: 'csv_import' },
      ]),
    );
    const snaps = await x.snapshots(I.tenant.A);
    expect(snaps).toHaveLength(2);
    expect(snaps.every((s) => s.catalog_version === 1)).toBe(true);

    // CoreCatalog.pricesAt: v1 → Large 38.000, v2 → Large 39.000 + Es Kopi Susu 25.000, v99 → null.
    const p1 = await x.asTenant(I.tenant.A, (tx) => CoreCatalog.pricesAt(tx, I.outlet.A_SNP, 1));
    const p2 = await x.asTenant(I.tenant.A, (tx) => CoreCatalog.pricesAt(tx, I.outlet.A_SNP, 2));
    const p99 = await x.asTenant(I.tenant.A, (tx) => CoreCatalog.pricesAt(tx, I.outlet.A_SNP, 99));
    expect(p1?.variants[I.catalogA.large]?.price).toBe(38_000n);
    expect(p1?.variants[newVars[0]?.id ?? '']).toBeUndefined();
    expect(p2?.variants[I.catalogA.large]?.price).toBe(39_000n);
    expect(p2?.variants[newVars[0]?.id ?? '']?.price).toBe(25_000n);
    expect(p99).toBeNull();

    // Audit harga 38.000 → 39.000 & ringkasan catalog.import (sha256).
    const varAudits = await x.audits(I.tenant.A, 'catalog.variant.update');
    expect(varAudits).toHaveLength(1);
    expect(varAudits[0]).toMatchObject({
      entity_id: I.catalogA.large,
      before: { sku: 'AREN-L', basePrice: 38_000 },
      after: { sku: 'AREN-L', basePrice: 39_000 },
    });
    const impAudits = await x.audits(I.tenant.A, 'catalog.import');
    expect(impAudits).toHaveLength(1);
    const impAfter = impAudits[0]?.after as {
      kind: string;
      summary: unknown;
      sha256: string;
    };
    expect(impAfter.kind).toBe('menu');
    expect(impAfter.summary).toEqual({ created: 1, updated: 1, archived: 0, unchanged: 1 });
    expect(impAfter.sha256).toMatch(/^[0-9a-f]{64}$/);

    // GET /pos/catalog memuat Es Kopi Susu Regular Rp25.000 & Large Rp39.000.
    const posRes = await x.posGet('/pos/catalog');
    expect(posRes.statusCode).toBe(200);
    const posBody = posRes.json() as {
      products: { name: string; variants: { name: string; price: number }[] }[];
    };
    const kopiSusu = posBody.products.find((p) => p.name === 'Es Kopi Susu');
    expect(kopiSusu?.variants).toEqual([
      expect.objectContaining({ name: 'Regular', price: 25_000 }),
    ]);
    const latte = posBody.products.find((p) => p.name === 'Aren Palm Latte');
    expect(latte?.variants.find((v) => v.name === 'Large')?.price).toBe(39_000);

    // Order lama tetap Rp38.000.
    const { rows: oldLines } = await x.admin.query<{ unit_price: string }>(
      `select unit_price from pos.order_line where id = $1`,
      [orderLineId],
    );
    expect(oldLines[0]?.unit_price).toBe('38000');

    // Impor ulang tanpa perubahan → tanpa snapshot tambahan.
    const exp2 = await x.get(rina, '/catalog/export/menu.csv');
    const same2 = await x.postCsv(rina, '/catalog/import/menu', exp2.body);
    expect(same2.statusCode).toBe(200);
    expect(CatalogImportResponseSchema.parse(same2.json())).toEqual({
      applied: false,
      summary: { created: 0, updated: 0, archived: 0, unchanged: 3 },
    });
    expect(await x.snapshots(I.tenant.A)).toHaveLength(2);

    // Arsipkan satu-satunya varian Es Kopi Susu → produknya ikut archived (tanpa DELETE).
    const archCsv = menuCsv([
      [
        newVars[0]?.sku ?? '',
        'Kopi',
        'Es Kopi Susu',
        'Regular',
        '25000',
        'tidak',
        'ya',
        'ya',
        '',
        '1',
        'archived',
      ],
    ]);
    const archRes = await x.postCsv(rina, '/catalog/import/menu', archCsv);
    expect(archRes.statusCode).toBe(200);
    expect(CatalogImportResponseSchema.parse(archRes.json())).toEqual({
      applied: true,
      summary: { created: 0, updated: 0, archived: 1, unchanged: 0 },
    });
    const { rows: archProd } = await x.admin.query<{ status: string }>(
      `select status from catalog.product where tenant_id = $1 and name = 'Es Kopi Susu'`,
      [I.tenant.A],
    );
    expect(archProd).toEqual([{ status: 'archived' }]);
  });

  it('AC2 catalog-csv.validation: 3 galat serentak (422 tanpa tulisan), header kurang (400), >2000 baris & >1 MB (413), dryRun tanpa tulisan', async () => {
    const snapBefore = (await x.snapshots(I.tenant.A)).length;
    const verBefore = await x.versions(I.tenant.A);

    // 1 perubahan valid + harga 32.5 + sku tak dikenal + kolom produk tidak sama (taxable beda di baris 3)
    const badCsv = menuCsv([
      ['AREN-M', 'Kopi', 'Aren Palm Latte', 'Medium', '33000', 'ya', 'ya', 'ya', '', '1', 'active'],
      [
        'AREN-L',
        'Kopi',
        'Aren Palm Latte',
        'Large',
        '32.5',
        'tidak',
        'tidak',
        'ya',
        '',
        '1',
        'active',
      ],
      ['UNKNOWN-99', 'Kopi', 'X', 'Reg', '20000', 'ya', 'ya', 'ya', '', '1', 'active'],
    ]);
    // Baris 3 punya PRICE_INVALID sehingga tidak masuk validRows; uji PRODUCT_FIELDS_MISMATCH di baris valid tersendiri!
    const badCsv3 = menuCsv([
      ['AREN-M', 'Kopi', 'Aren Palm Latte', 'Medium', '33000', 'ya', 'ya', 'ya', '', '1', 'active'],
      [
        'AREN-L',
        'Kopi',
        'Aren Palm Latte',
        'Large',
        '39000',
        'tidak',
        'tidak',
        'ya',
        '',
        '1',
        'active',
      ],
      ['', 'Kopi', 'Baru A', 'Reg', '32.5', 'ya', 'ya', 'ya', '', '1', 'active'],
      ['SKU-ASING', 'Kopi', 'Baru B', 'Reg', '20000', 'ya', 'ya', 'ya', '', '1', 'active'],
    ]);
    const res422 = await x.postCsv(rina, '/catalog/import/menu', badCsv3);
    expect(res422.statusCode).toBe(422);
    const err422 = parseErr(res422);
    expect(err422.code).toBe('CSV_INVALID');
    const errs422 = err422.code === 'CSV_INVALID' ? err422.details.errors : [];
    expect(errs422).toEqual(
      expect.arrayContaining([
        { row: 3, column: 'taxable', code: 'PRODUCT_FIELDS_MISMATCH' },
        { row: 4, column: 'base_price', code: 'PRICE_INVALID' },
        { row: 5, column: 'sku', code: 'SKU_NOT_FOUND' },
      ]),
    );
    expect(errs422).toHaveLength(3);
    expect(badCsv.length).toBeGreaterThan(0);
    // Tidak ada tulisan: harga Medium tetap 32000, versi & snapshot tidak bertambah.
    const { rows: med } = await x.admin.query<{ base_price: string }>(
      `select base_price from catalog.variant where id = $1`,
      [I.catalogA.medium],
    );
    expect(med[0]?.base_price).toBe('32000');
    expect(await x.versions(I.tenant.A)).toEqual(verBefore);
    expect(await x.snapshots(I.tenant.A)).toHaveLength(snapBefore);

    // 2 default aktif pada produk yang sama → DEFAULT_VARIANT_MULTIPLE
    const multiDef = menuCsv([
      ['AREN-M', 'Kopi', 'Aren Palm Latte', 'Medium', '32000', 'ya', 'ya', 'ya', '', '1', 'active'],
      ['AREN-L', 'Kopi', 'Aren Palm Latte', 'Large', '39000', 'ya', 'ya', 'ya', '', '1', 'active'],
    ]);
    const resMulti = await x.postCsv(rina, '/catalog/import/menu', multiDef);
    expect(errCode(resMulti)).toEqual([422, 'CSV_INVALID']);
    const parsedMulti = parseErr(resMulti);
    expect(
      parsedMulti.code === 'CSV_INVALID' &&
        parsedMulti.details.errors.some((e) => e.code === 'DEFAULT_VARIANT_MULTIPLE'),
    ).toBe(true);

    // Tanpa kolom sku → 400 CSV_HEADER_INVALID; UTF-8 rusak → 400 CSV_HEADER_INVALID
    const noSku = toCsv([MENU_CSV_COLUMNS.filter((c) => c !== 'sku')]);
    expect(errCode(await x.postCsv(rina, '/catalog/import/menu', noSku))).toEqual([
      400,
      'CSV_HEADER_INVALID',
    ]);
    // QA-CAT002-01: header asing ±900 KB + NUL tidak dipantulkan mentah di pesan galat
    const longHeader = toCsv([[`\u0000${'h'.repeat(900_000)}`, ...MENU_CSV_COLUMNS]]);
    const resLong = await x.postCsv(rina, '/catalog/import/menu', longHeader);
    expect(errCode(resLong)).toEqual([400, 'CSV_HEADER_INVALID']);
    const longMsg = parseErr(resLong).message;
    expect(longMsg.length).toBeLessThanOrEqual(120);
    expect(longMsg).not.toContain('\u0000');
    expect(
      errCode(await x.postCsv(rina, '/catalog/import/menu', Buffer.from([0xff, 0xfe, 0x00]))),
    ).toEqual([400, 'CSV_HEADER_INVALID']);
    expect(
      errCode(await x.postCsv(rina, '/catalog/import/menu', '{}', 'application/json')),
    ).toEqual([400, 'VALIDATION']);

    // 2.001 baris → 413 CSV_TOO_LARGE; >1 MiB → 413 CSV_TOO_LARGE
    const rowLine = ',Kopi,P,V,10000,ya,ya,ya,,1,active\r\n';
    const overRows = `${MENU_CSV_COLUMNS.join(',')}\r\n${rowLine.repeat(2001)}`;
    expect(errCode(await x.postCsv(rina, '/catalog/import/menu', overRows))).toEqual([
      413,
      'CSV_TOO_LARGE',
    ]);
    const overBytes = Buffer.alloc(CSV_MAX_BYTES + 1, 'a');
    expect(errCode(await x.postCsv(rina, '/catalog/import/menu', overBytes))).toEqual([
      413,
      'CSV_TOO_LARGE',
    ]);

    // dryRun=true pada file valid → ringkasan tanpa tulisan/versi/snapshot/audit
    const validDry = menuCsv([
      ['AREN-M', 'Kopi', 'Aren Palm Latte', 'Medium', '34000', 'ya', 'ya', 'ya', '', '1', 'active'],
      ['', 'Teh', 'Matcha Latte', 'Regular', '30000', 'ya', 'ya', 'ya', '', '2', 'active'],
    ]);
    const dryRes = await x.postCsv(rina, '/catalog/import/menu?dryRun=true', validDry);
    expect(dryRes.statusCode).toBe(200);
    expect(CatalogImportResponseSchema.parse(dryRes.json())).toEqual({
      applied: false,
      summary: { created: 1, updated: 1, archived: 0, unchanged: 0 },
    });
    expect(await x.versions(I.tenant.A)).toEqual(verBefore);
    expect(await x.snapshots(I.tenant.A)).toHaveLength(snapBefore);
  });

  it('AC4 catalog-csv.tenant-isolation & security: SKU tenant B ditolak, formula roundtrip, Mila 403, 2 impor paralel naik versi 2×', async () => {
    // 1. SKU tenant B (AMER-M) di impor tenant A → SKU_NOT_FOUND, harga tenant B tetap 28.000.
    const crossTenant = menuCsv([
      ['AMER-M', 'Kopi', 'Iced Americano', 'Medium', '99000', 'ya', 'ya', 'ya', '', '1', 'active'],
    ]);
    const crossRes = await x.postCsv(rina, '/catalog/import/menu', crossTenant);
    expect(errCode(crossRes)).toEqual([422, 'CSV_INVALID']);
    const crossErr = parseErr(crossRes);
    expect(crossErr.code === 'CSV_INVALID' && crossErr.details.errors[0]).toEqual({
      row: 2,
      column: 'sku',
      code: 'SKU_NOT_FOUND',
    });
    const { rows: amerB } = await x.admin.query<{ base_price: string }>(
      `select base_price from catalog.variant where id = $1`,
      [I.catalogB.medium],
    );
    expect(amerB[0]?.base_price).toBe('28000');

    // Tenant B impor datanya sendiri berhasil & tidak menyentuh versi tenant A.
    const verABefore = await x.versions(I.tenant.A);
    const resB = await x.postCsv(
      andi,
      '/catalog/import/menu',
      menuCsv([
        [
          'AMER-M',
          'Kopi',
          'Iced Americano',
          'Medium',
          '29000',
          'ya',
          'ya',
          'ya',
          '',
          '1',
          'active',
        ],
      ]),
    );
    expect(resB.statusCode).toBe(200);
    expect(await x.versions(I.tenant.A)).toEqual(verABefore);
    expect(await x.versions(I.tenant.B)).toEqual({ [I.outlet.B_SNP]: 2 });

    // 2. Formula roundtrip: =HYPERLINK("x") diekspor sebagai '=HYPERLINK("x") dan diimpor kembali tanpa awalan '.
    const formulaCsv = menuCsv([
      ['', 'Kopi', '=HYPERLINK("x")', 'Std', '15000', 'ya', 'ya', 'ya', '', '1', 'active'],
    ]);
    expect(formulaCsv).toContain(`"'=HYPERLINK(""x"")"`);
    expect((await x.postCsv(rina, '/catalog/import/menu', formulaCsv)).statusCode).toBe(200);
    const { rows: formulaProd } = await x.admin.query<{ name: string }>(
      `select name from catalog.product where tenant_id = $1 and name like '%HYPERLINK%'`,
      [I.tenant.A],
    );
    expect(formulaProd[0]?.name).toBe('=HYPERLINK("x")');
    // Ekspor → impor ulang tetap unchanged (tidak menambah awalan ' lagi).
    const expF = await x.get(rina, '/catalog/export/menu.csv');
    expect(expF.body).toContain(`"'=HYPERLINK(""x"")"`);
    const reImp = await x.postCsv(rina, '/catalog/import/menu', expF.body);
    expect(reImp.statusCode).toBe(200);
    expect(CatalogImportResponseSchema.parse(reImp.json()).applied).toBe(false);

    // 3. Mila (Manager SNP saja) → 403; BrandManager (semua outlet) → 200.
    expect(errCode(await x.postCsv(mila, '/catalog/import/menu', expF.body))).toEqual([
      403,
      'FORBIDDEN',
    ]);
    expect(
      (await x.postCsv(brandManager, '/catalog/import/menu?dryRun=true', expF.body)).statusCode,
    ).toBe(200);

    // 4. Dua impor paralel → berurutan lewat pg_advisory_xact_lock, versi naik tepat 2×.
    const vStart = (await x.versions(I.tenant.A))[I.outlet.A_SNP] ?? 1;
    const p1 = menuCsv([
      ['', 'Non-Kopi', 'Paralel 1', 'Reg', '21000', 'ya', 'ya', 'ya', '', '3', 'active'],
    ]);
    const p2 = menuCsv([
      ['', 'Non-Kopi', 'Paralel 2', 'Reg', '22000', 'ya', 'ya', 'ya', '', '3', 'active'],
    ]);
    const [r1, r2] = await Promise.all([
      x.postCsv(rina, '/catalog/import/menu', p1),
      x.postCsv(rina, '/catalog/import/menu', p2),
    ]);
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    expect(await x.versions(I.tenant.A)).toEqual({
      [I.outlet.A_SNP]: vStart + 2,
      [I.outlet.A_KMG]: vStart + 2,
    });
  });
});
