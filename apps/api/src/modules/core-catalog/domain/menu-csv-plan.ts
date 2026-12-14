import type { CsvImportSummary, ParsedCsv, Rupiah } from '@seduhin/contracts';

import { RowReader } from './csv-values.js';
import type { RowIssue } from './csv-values.js';

// CORE_CATALOG-002 · semantik `menu.csv` (satu baris per varian), murni: baris file + keadaan katalog tenant →
// rencana tulis (upsert, tanpa hapus) + galat per baris. Penerapan & audit di `application/menu-csv.ts`.

export interface MenuRow {
  line: number;
  sku?: string;
  category: string;
  product: string;
  variant: string;
  price: Rupiah;
  isDefault?: boolean;
  taxable: boolean;
  requiresPreparation: boolean;
  groups: string[];
  sortOrder?: number;
  status: 'active' | 'archived';
}

export interface StateVariant {
  id: string;
  productId: string;
  sku: string;
  name: string;
  basePrice: Rupiah;
  isDefault: boolean;
  status: 'active' | 'archived';
}
export interface StateProduct {
  id: string;
  categoryId: string;
  name: string;
  taxable: boolean;
  requiresPreparation: boolean;
  status: 'active' | 'archived';
  /** Kode grup tautan `active` ke grup `active`, urut tampil. */
  groups: string[];
}
export interface CatalogState {
  categories: { id: string; name: string; sortOrder: number }[];
  products: StateProduct[];
  variants: StateVariant[];
  /** Kode grup modifier `active` (target sah kolom `modifier_groups`). */
  activeGroupCodes: ReadonlySet<string>;
}

export interface VariantPlan {
  /** Ada = ubah varian ini; kosong = varian baru (sku dibuat penerap). */
  before?: StateVariant;
  name: string;
  price: Rupiah;
  isDefault: boolean;
  status: 'active' | 'archived';
  /** Berubah (baru, atau data berbeda dari `before`). */
  changed: boolean;
}
export interface ProductPlan {
  id?: string;
  /** Kunci kategori (nama huruf kecil): kategori ada atau akan dibuat. */
  categoryKey: string;
  categoryId?: string;
  name: string;
  taxable: boolean;
  requiresPreparation: boolean;
  status: 'active' | 'archived';
  groups: string[];
  fieldsChanged: boolean;
  groupsChanged: boolean;
  variants: VariantPlan[];
}
export interface MenuPlan {
  newCategories: { key: string; name: string }[];
  /** Hanya produk yang berubah atau baru. */
  products: ProductPlan[];
  summary: CsvImportSummary;
}

const key = (s: string) => s.toLowerCase();

/** Baris file → `MenuRow` + galat sel; `index` = peta kolom → indeks header. */
export function parseMenuRows(
  csv: ParsedCsv,
  index: ReadonlyMap<string, number>,
): { rows: MenuRow[]; issues: RowIssue[] } {
  const issues: RowIssue[] = [];
  const rows: MenuRow[] = [];
  for (const record of csv.rows) {
    if (record.cells.length !== csv.header.length) {
      issues.push({ row: record.line, column: '', code: 'ROW_COLUMNS_MISMATCH' });
      continue;
    }
    const before = issues.length;
    const r = new RowReader(record, index, issues);
    const sku = r.optionalText('sku', 40);
    const category = r.text('category', 40);
    const product = r.text('product', 80);
    const variant = r.text('variant', 80);
    const price = r.price('base_price');
    const isDefault = r.optionalBool('is_default_variant');
    const taxable = r.bool('taxable', true);
    const requiresPreparation = r.bool('requires_preparation', true);
    const sortOrder = r.int('sort_order');
    const status = r.status('status');
    const groups = r
      .raw('modifier_groups')
      .split('|')
      .map((g) => g.trim())
      .filter((g) => g !== '');
    if (new Set(groups).size !== groups.length) r.fail('modifier_groups', 'FIELD_INVALID');
    if (
      issues.length > before ||
      category === undefined ||
      product === undefined ||
      variant === undefined ||
      price === undefined ||
      taxable === undefined ||
      requiresPreparation === undefined ||
      status === undefined
    )
      continue;
    rows.push({
      line: record.line,
      ...(sku === undefined ? {} : { sku }),
      category,
      product,
      variant,
      price,
      ...(isDefault === undefined ? {} : { isDefault }),
      taxable,
      requiresPreparation,
      groups,
      ...(sortOrder === undefined ? {} : { sortOrder }),
      status,
    });
  }
  return { rows, issues };
}

interface Entry {
  row: MenuRow;
  existing?: StateVariant;
}
interface Candidate {
  status: 'active' | 'archived';
  flag: boolean;
  order: number;
}

/** Rencana impor `menu.csv`; `issues` tidak kosong = file ditolak (tanpa tulisan). */
export function planMenuImport(
  rows: readonly MenuRow[],
  state: CatalogState,
): { plan: MenuPlan; issues: RowIssue[] } {
  const issues: RowIssue[] = [];
  const bySku = new Map(state.variants.map((v) => [v.sku, v]));
  const categoryName = new Map(state.categories.map((c) => [c.id, c.name]));
  const categoryByName = new Map<string, string>();
  for (const c of [...state.categories].sort((a, b) => a.sortOrder - b.sortOrder))
    if (!categoryByName.has(key(c.name))) categoryByName.set(key(c.name), c.id);
  const productByName = new Map<string, StateProduct>();
  for (const p of [...state.products].sort((a, b) => a.id.localeCompare(b.id))) {
    const k = `${key(categoryName.get(p.categoryId) ?? '')}\u0000${key(p.name)}`;
    if (!productByName.has(k)) productByName.set(k, p);
  }
  const productById = new Map(state.products.map((p) => [p.id, p]));

  // 1. Kelompokkan baris per produk (sku → produk varian itu; baru → produk bernama sama, atau produk baru).
  const groups = new Map<string, Entry[]>();
  const seenSku = new Set<string>();
  for (const row of rows) {
    let existing: StateVariant | undefined;
    if (row.sku !== undefined) {
      existing = bySku.get(row.sku);
      if (!existing) {
        issues.push({ row: row.line, column: 'sku', code: 'SKU_NOT_FOUND' });
        continue;
      }
      if (seenSku.has(row.sku)) {
        issues.push({ row: row.line, column: 'sku', code: 'SKU_DUPLICATE' });
        continue;
      }
      seenSku.add(row.sku);
    }
    const named = productByName.get(`${key(row.category)}\u0000${key(row.product)}`);
    const k = existing
      ? `p:${existing.productId}`
      : named
        ? `p:${named.id}`
        : `n:${key(row.category)}\u0000${key(row.product)}`;
    groups.set(k, [...(groups.get(k) ?? []), { row, existing }]);
  }

  const plan: MenuPlan = {
    newCategories: [],
    products: [],
    summary: { created: 0, updated: 0, archived: 0, unchanged: 0 },
  };
  const newCategoryKeys = new Set<string>();
  for (const [gk, entries] of groups) {
    const ref = entries[0]?.row;
    if (!ref) continue;
    // 2. Kolom produk sama di semua baris; kode grup harus grup aktif yang ada.
    const mismatch = (a: MenuRow, b: MenuRow) =>
      key(a.category) !== key(b.category)
        ? 'category'
        : key(a.product) !== key(b.product)
          ? 'product'
          : a.taxable !== b.taxable
            ? 'taxable'
            : a.requiresPreparation !== b.requiresPreparation
              ? 'requires_preparation'
              : a.groups.join('|') !== b.groups.join('|')
                ? 'modifier_groups'
                : undefined;
    for (const { row } of entries.slice(1)) {
      const column = mismatch(ref, row);
      if (column) issues.push({ row: row.line, column, code: 'PRODUCT_FIELDS_MISMATCH' });
    }
    for (const { row } of entries)
      if (row.groups.some((c) => !state.activeGroupCodes.has(c)))
        issues.push({ row: row.line, column: 'modifier_groups', code: 'GROUP_CODE_UNKNOWN' });

    // 3. Keadaan akhir varian produk: varian ada (ditimpa baris file) + varian baru; varian di luar file tidak disentuh.
    const product = gk.startsWith('p:') ? productById.get(gk.slice(2)) : undefined;
    const inFile = new Set(entries.flatMap((e) => (e.existing ? [e.existing.id] : [])));
    const untouched = state.variants.filter(
      (v) => v.productId === product?.id && !inFile.has(v.id),
    );
    const candidates: Candidate[] = [
      ...entries.map((e, i) => ({
        status: e.row.status,
        flag: e.row.isDefault === true,
        order: e.row.sortOrder ?? 1_000_000_000 + i,
      })),
      ...untouched.map((v, i) => ({
        status: v.status,
        flag: v.isDefault,
        order: 2_000_000_000 + i,
      })),
    ];
    const active = candidates.filter((c) => c.status === 'active');
    const flagged = active.filter((c) => c.flag);
    if (flagged.length > 1)
      issues.push({
        row: ref.line,
        column: 'is_default_variant',
        code: 'DEFAULT_VARIANT_MULTIPLE',
      });
    const chosen = flagged[0] ?? [...active].sort((a, b) => a.order - b.order)[0];
    const names = new Map<string, number>();
    for (const n of [...entries.map((e) => e.row.variant), ...untouched.map((v) => v.name)])
      names.set(key(n), (names.get(key(n)) ?? 0) + 1);
    for (const { row, existing } of entries)
      if (!existing && (names.get(key(row.variant)) ?? 0) > 1)
        issues.push({ row: row.line, column: 'variant', code: 'VARIANT_DUPLICATE' });

    // 4. Selisih terhadap keadaan sekarang.
    const catKey = key(ref.category);
    const categoryId = categoryByName.get(catKey);
    if (!categoryId && !newCategoryKeys.has(catKey)) {
      newCategoryKeys.add(catKey);
      plan.newCategories.push({ key: catKey, name: ref.category });
    }
    const status = active.length > 0 ? 'active' : 'archived';
    const variants = entries.map(({ row, existing }, i): VariantPlan => {
      const isDefault = row.status === 'active' && candidates[i] === chosen;
      const changed =
        existing?.name !== row.variant ||
        existing.basePrice !== row.price ||
        existing.status !== row.status ||
        existing.isDefault !== isDefault;
      return {
        ...(existing ? { before: existing } : {}),
        name: row.variant,
        price: row.price,
        isDefault,
        status: row.status,
        changed,
      };
    });
    const fieldsChanged =
      !product ||
      product.categoryId !== categoryId ||
      product.name !== ref.product ||
      product.taxable !== ref.taxable ||
      product.requiresPreparation !== ref.requiresPreparation ||
      product.status !== status;
    const groupsChanged = (product?.groups ?? []).join('|') !== ref.groups.join('|');
    const productChanged = fieldsChanged || groupsChanged;
    for (const v of variants) {
      if (!v.before) plan.summary.created++;
      else if (!v.changed && !productChanged) plan.summary.unchanged++;
      else if (v.before.status === 'active' && v.status === 'archived') plan.summary.archived++;
      else plan.summary.updated++;
    }
    if (productChanged || variants.some((v) => v.changed))
      plan.products.push({
        ...(product ? { id: product.id } : {}),
        categoryKey: catKey,
        ...(categoryId ? { categoryId } : {}),
        name: ref.product,
        taxable: ref.taxable,
        requiresPreparation: ref.requiresPreparation,
        status,
        groups: ref.groups,
        fieldsChanged,
        groupsChanged,
        variants,
      });
  }
  return { plan, issues: issues.sort((a, b) => a.row - b.row) };
}
