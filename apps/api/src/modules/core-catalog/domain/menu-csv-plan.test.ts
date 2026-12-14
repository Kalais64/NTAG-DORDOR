// CORE_CATALOG-002 (AC1/AC2 sisi domain, tanpa DB): semantik `menu.csv` murni.
import { MENU_CSV_COLUMNS, parseCsv, toCsv } from '@seduhin/contracts';
import { describe, expect, it } from 'vitest';

import { mapHeader } from './csv-values.js';
import { parseMenuRows, planMenuImport } from './menu-csv-plan.js';
import type { CatalogState } from './menu-csv-plan.js';

const state: CatalogState = {
  categories: [{ id: 'cat-kopi', name: 'Kopi', sortOrder: 1 }],
  products: [
    {
      id: 'p-aren',
      categoryId: 'cat-kopi',
      name: 'Aren Palm Latte',
      taxable: true,
      requiresPreparation: true,
      status: 'active',
      groups: ['susu'],
    },
  ],
  variants: [
    {
      id: 'v-m',
      productId: 'p-aren',
      sku: 'AREN-M',
      name: 'Medium',
      basePrice: 32_000n,
      isDefault: true,
      status: 'active',
    },
    {
      id: 'v-l',
      productId: 'p-aren',
      sku: 'AREN-L',
      name: 'Large',
      basePrice: 38_000n,
      isDefault: false,
      status: 'active',
    },
  ],
  activeGroupCodes: new Set(['susu', 'gula']),
};

const exported = [
  [...MENU_CSV_COLUMNS],
  ['AREN-M', 'Kopi', 'Aren Palm Latte', 'Medium', '32000', 'ya', 'ya', 'ya', 'susu', '1', 'active'],
  [
    'AREN-L',
    'Kopi',
    'Aren Palm Latte',
    'Large',
    '38000',
    'tidak',
    'ya',
    'ya',
    'susu',
    '2',
    'active',
  ],
];

function run(rows: string[][], delimiter: ',' | ';' = ',') {
  const csv = parseCsv(toCsv(rows, delimiter));
  const index = mapHeader(csv.header, MENU_CSV_COLUMNS);
  if (!index) throw new Error('header');
  const parsed = parseMenuRows(csv, index);
  const planned = planMenuImport(parsed.rows, state);
  return { ...planned, cellIssues: parsed.issues };
}
const edit = (row: number, col: string, value: string) =>
  exported.map((r, i) =>
    i === row ? r.map((c, j) => (j === MENU_CSV_COLUMNS.indexOf(col as never) ? value : c)) : r,
  );

describe('mapHeader', () => {
  it('tanpa beda huruf besar/kecil, urutan bebas; kurang/tak dikenal/ganda → null', () => {
    const cols = ['a', 'b'];
    expect(mapHeader(['B', 'a'], cols)).toEqual(
      new Map([
        ['b', 0],
        ['a', 1],
      ]),
    );
    expect(mapHeader(['a'], cols)).toBeNull();
    expect(mapHeader(['a', 'b', 'c'], cols)).toBeNull();
    expect(mapHeader(['a', 'a', 'b'], cols)).toBeNull();
  });
});

describe('planMenuImport (AC1)', () => {
  it('ekspor apa adanya → semua unchanged, tanpa produk berubah', () => {
    const r = run(exported);
    expect(r.issues).toEqual([]);
    expect(r.cellIssues).toEqual([]);
    expect(r.plan.summary).toEqual({ created: 0, updated: 0, archived: 0, unchanged: 2 });
    expect(r.plan.products).toEqual([]);
  });

  it('harga Large 39.000 (berpemisah `;`, format Rp) + baris baru tanpa sku → updated 1, created 1', () => {
    const rows = [
      ...edit(2, 'base_price', 'Rp 39.000'),
      ['', 'Kopi', 'Es Kopi Susu', 'Regular', '25000', '', 'ya', 'ya', '', '', ''],
    ];
    const r = run(rows, ';');
    expect(r.issues).toEqual([]);
    expect(r.plan.summary).toEqual({ created: 1, updated: 1, archived: 0, unchanged: 1 });
    const aren = r.plan.products.find((p) => p.id === 'p-aren');
    expect(aren?.fieldsChanged).toBe(false);
    expect(aren?.variants.filter((v) => v.changed).map((v) => [v.before?.sku, v.price])).toEqual([
      ['AREN-L', 39_000n],
    ]);
    const baru = r.plan.products.find((p) => !p.id);
    expect(baru).toMatchObject({ name: 'Es Kopi Susu', categoryId: 'cat-kopi', status: 'active' });
    expect(baru?.variants[0]).toMatchObject({ name: 'Regular', price: 25_000n, isDefault: true });
    expect(r.plan.newCategories).toEqual([]);
  });

  it('kategori baru dibuat dari nama (sekali walau dipakai banyak baris, tanpa beda huruf)', () => {
    const r = run([
      [...MENU_CSV_COLUMNS],
      ['', 'Makanan', 'Roti', 'Polos', '10000', '', '', '', '', '', ''],
      ['', 'makanan', 'Kue', 'Coklat', '12000', '', '', '', '', '', ''],
    ]);
    expect(r.issues).toEqual([]);
    expect(r.plan.newCategories).toEqual([{ key: 'makanan', name: 'Makanan' }]);
    expect(r.plan.summary.created).toBe(2);
  });

  it('semua varian archived → produk archived; varian archived tercatat di summary.archived', () => {
    const r = run(
      edit(1, 'status', 'arsip').map((row, i) =>
        i === 2 ? row.map((c, j) => (j === 10 ? 'archived' : c)) : row,
      ),
    );
    expect(r.issues).toEqual([]);
    expect(r.plan.summary).toEqual({ created: 0, updated: 0, archived: 2, unchanged: 0 });
    expect(r.plan.products[0]).toMatchObject({
      id: 'p-aren',
      status: 'archived',
      fieldsChanged: true,
    });
    expect(r.plan.products[0]?.variants.every((v) => !v.isDefault)).toBe(true);
  });

  it('tautan modifier_groups berubah → groupsChanged; sama → tidak', () => {
    const rows = exported.map((r, i) =>
      i === 0 ? r : r.map((c, j) => (j === 8 ? 'gula|susu' : c)),
    );
    const r = run(rows);
    expect(r.plan.products[0]).toMatchObject({ groupsChanged: true, groups: ['gula', 'susu'] });
  });
});

describe('planMenuImport (AC2/AC4 galat per baris)', () => {
  it('harga 32.5 + sku tak dikenal + kolom produk beda → 3 galat (baris, kolom, kode), file ditolak', () => {
    const rows = [
      ...edit(2, 'base_price', '39000'),
      [
        'NOPE-1',
        'Kopi',
        'Aren Palm Latte',
        'XL',
        '40000',
        'tidak',
        'ya',
        'ya',
        'susu',
        '3',
        'active',
      ],
      [
        '',
        'Kopi',
        'Aren Palm Latte',
        'Jumbo',
        '45000',
        'tidak',
        'tidak',
        'ya',
        'susu',
        '4',
        'active',
      ],
      ['', 'Kopi', 'Es Teh', 'Manis', '32.5', '', '', '', '', '', ''],
    ];
    const r = run(rows);
    const all = [...r.cellIssues, ...r.issues].sort((x, y) => x.row - y.row);
    expect(all).toEqual([
      { row: 4, column: 'sku', code: 'SKU_NOT_FOUND' },
      { row: 5, column: 'taxable', code: 'PRODUCT_FIELDS_MISMATCH' },
      { row: 6, column: 'base_price', code: 'PRICE_INVALID' },
    ]);
  });

  it('sku ganda, varian baru kembar, kode grup tak dikenal, default ganda, kolom kurang', () => {
    const dupSku = run([...exported, exported[1] ?? []]);
    expect(dupSku.issues).toEqual([{ row: 4, column: 'sku', code: 'SKU_DUPLICATE' }]);
    const dupVariant = run([
      ...exported,
      ['', 'Kopi', 'Aren Palm Latte', 'medium', '1000', 'tidak', 'ya', 'ya', 'susu', '', ''],
    ]);
    expect(dupVariant.issues).toEqual([{ row: 4, column: 'variant', code: 'VARIANT_DUPLICATE' }]);
    const group = run(
      edit(1, 'modifier_groups', 'hantu').map((r, i) =>
        i === 2 ? r.map((c, j) => (j === 8 ? 'hantu' : c)) : r,
      ),
    );
    expect(group.issues.map((i) => i.code)).toEqual(['GROUP_CODE_UNKNOWN', 'GROUP_CODE_UNKNOWN']);
    const twoDefaults = run(edit(2, 'is_default_variant', 'ya'));
    expect(twoDefaults.issues).toEqual([
      { row: 2, column: 'is_default_variant', code: 'DEFAULT_VARIANT_MULTIPLE' },
    ]);
    const short = parseMenuRows(
      parseCsv(`${MENU_CSV_COLUMNS.join(',')}\r\nA,B\r\n`),
      mapHeader([...MENU_CSV_COLUMNS], MENU_CSV_COLUMNS) ?? new Map(),
    );
    expect(short.issues).toEqual([{ row: 2, column: '', code: 'ROW_COLUMNS_MISMATCH' }]);
  });

  it('nilai sel: boolean, status, nama terlalu panjang, sort_order bukan angka → FIELD_INVALID', () => {
    const rows = [
      [...MENU_CSV_COLUMNS],
      ['', 'K'.repeat(41), 'P'.repeat(81), '', '1000', 'mungkin', 'x', '', '', 'abc', 'hapus'],
    ];
    const { cellIssues } = run(rows);
    expect(cellIssues.map((i) => i.column).sort()).toEqual(
      [
        'category',
        'is_default_variant',
        'product',
        'sort_order',
        'status',
        'taxable',
        'variant',
      ].sort(),
    );
    expect(new Set(cellIssues.map((i) => i.code))).toEqual(new Set(['FIELD_INVALID']));
  });

  it('sku milik tenant lain tidak ada di state (RLS) → SKU_NOT_FOUND, state tidak berubah', () => {
    const r = run([
      [...MENU_CSV_COLUMNS],
      ['B-AMER-M', 'Kopi', 'Iced Americano', 'Medium', '28000', 'ya', 'ya', 'ya', '', '', ''],
    ]);
    expect(r.issues).toEqual([{ row: 2, column: 'sku', code: 'SKU_NOT_FOUND' }]);
    expect(r.plan.products).toEqual([]);
  });
});
