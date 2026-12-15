import {
  CsvCategoryNameSchema,
  CsvItemNameSchema,
  MENU_CSV_COLUMNS,
  RupiahCodec,
} from '@seduhin/contracts';
import type {
  CatalogImportResponse,
  CatalogImportSummary,
  CsvRowError,
  MenuCsvColumn,
  ModifierChanges,
} from '@seduhin/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { audit } from '../../../platform/audit/index.js';
import { uuidv7 } from '../../../platform/db/uuidv7.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import {
  category,
  modifierGroup,
  product,
  productModifierGroup,
  variant,
} from '../infra/schema.js';
import {
  checkMismatch,
  groupBy,
  parseCsvUpload,
  rowReader,
  throwIfCsvErrors,
} from './catalog-import-parse.js';
import { bumpVersionOnce, lockCatalogWrite } from './catalog-version.js';
import { ModifierWriter, serverCode } from './modifier-writer.js';

const TENANT = sql`platform.current_tenant_id()`;
type Status = 'active' | 'archived';
type Variant = typeof variant.$inferSelect;
/** Isi audit varian (BR-02-4): Rupiah sebagai angka JSON. */
const varView = (v: { sku: string; name: string; basePrice: bigint; status: string }) => ({
  sku: v.sku,
  name: v.name,
  basePrice: z.encode(RupiahCodec, v.basePrice),
  status: v.status,
});
const VAR_FIELDS = ['name', 'basePrice', 'isDefault', 'status'] as const;
const PROD_FIELDS = ['categoryId', 'name', 'taxable', 'requiresPreparation', 'status'] as const;
const prodKey = (cat: string, prod: string) => `${cat.toLowerCase()}\0${prod.toLowerCase()}`;

interface MenuRow {
  row: number;
  sku?: string;
  category: string;
  product: string;
  variant: string;
  basePrice: bigint;
  isDefault: boolean;
  taxable: boolean;
  requiresPreparation: boolean;
  modifierGroups: string[];
  sortOrder?: number;
  status: Status;
}
const PRODUCT_CHECKS: [MenuCsvColumn, (x: MenuRow) => unknown][] = [
  ['category', (x) => x.category],
  ['product', (x) => x.product],
  ['taxable', (x) => x.taxable],
  ['requires_preparation', (x) => x.requiresPreparation],
  ['modifier_groups', (x) => x.modifierGroups.join('|')],
];

/**
 * Impor `menu.csv` (CORE_CATALOG-002): validasi semua baris dulu (422 tanpa tulisan), upsert idempoten per `sku`
 * (kosong = varian baru, `sku` dibuat server), tautan modifier lewat `ModifierWriter`, audit harga/nama before/after.
 * Data tenant lain tidak terlihat (RLS), jadi `sku` miliknya = `SKU_NOT_FOUND`. Varian/produk di luar file tidak disentuh.
 */
export async function importMenuCsv(
  tx: Tx,
  tenantId: string,
  raw: Buffer,
  dryRun: boolean,
): Promise<CatalogImportResponse> {
  const { sha256, index, rows } = parseCsvUpload(raw, MENU_CSV_COLUMNS);
  if (!dryRun) await lockCatalogWrite(tx);

  const cats = await tx.select().from(category);
  const prods = await tx.select().from(product);
  const vars = await tx.select().from(variant);
  const activeCodes = new Set(
    (
      await tx
        .select({ code: modifierGroup.code })
        .from(modifierGroup)
        .where(eq(modifierGroup.status, 'active'))
    ).map((g) => g.code),
  );
  // Urutan tautan = urutan ekspor, supaya ekspor → impor apa adanya tidak terbaca sebagai perubahan.
  const links = await tx
    .select({ productId: productModifierGroup.productId, code: modifierGroup.code })
    .from(productModifierGroup)
    .innerJoin(
      modifierGroup,
      and(eq(modifierGroup.id, productModifierGroup.groupId), eq(modifierGroup.status, 'active')),
    )
    .where(eq(productModifierGroup.status, 'active'))
    .orderBy(
      asc(productModifierGroup.sortOrder),
      asc(modifierGroup.sortOrder),
      asc(modifierGroup.id),
    );
  const catById = new Map(cats.map((c) => [c.id, c]));
  const catByName = new Map(cats.map((c) => [c.name.toLowerCase(), c]));
  const prodById = new Map(prods.map((p) => [p.id, p]));
  const prodByName = new Map(
    prods.map((p) => [prodKey(catById.get(p.categoryId)?.name ?? '', p.name), p.id]),
  );
  const varBySku = new Map(vars.map((v) => [v.sku, v]));
  const linksOf = groupBy(links, (l) => l.productId);

  const errors: CsvRowError[] = [];
  const valid: MenuRow[] = [];
  const seenSkus = new Set<string>();
  for (const r of rows) {
    if (r.cells.length !== MENU_CSV_COLUMNS.length) {
      errors.push({ row: r.rowNumber, column: 'row', code: 'ROW_MALFORMED' });
      continue;
    }
    const startErrs = errors.length;
    const rd = rowReader(r, index, errors);
    const sku = rd.code('sku');
    if (sku) {
      if (seenSkus.has(sku)) rd.err('sku', 'DUPLICATE_SKU');
      else if (!varBySku.has(sku)) rd.err('sku', 'SKU_NOT_FOUND');
      seenSkus.add(sku);
    }
    const cat = rd.text('category', CsvCategoryNameSchema);
    const prod = rd.text('product', CsvItemNameSchema);
    const varName = rd.text('variant', CsvItemNameSchema);
    const basePrice = rd.rupiah('base_price');
    const isDefault = rd.bool('is_default_variant', false);
    const taxable = rd.bool('taxable', true);
    const requiresPreparation = rd.bool('requires_preparation', true);
    const groupCodes = rd.raw('modifier_groups');
    const modifierGroups = groupCodes ? groupCodes.split('|').map((t) => t.trim()) : [];
    if (modifierGroups.some((g) => !activeCodes.has(g)))
      rd.err('modifier_groups', 'GROUP_CODE_UNKNOWN');
    else if (new Set(modifierGroups).size !== modifierGroups.length)
      rd.err('modifier_groups', 'DUPLICATE_CODE');
    const sortOrder = rd.optInt('sort_order');
    const status = rd.status('status');
    if (
      errors.length > startErrs ||
      !cat ||
      !prod ||
      !varName ||
      basePrice === null ||
      isDefault === null ||
      taxable === null ||
      requiresPreparation === null ||
      sortOrder === null ||
      !status
    )
      continue;
    valid.push({
      row: r.rowNumber,
      ...(sku ? { sku } : {}),
      category: cat,
      product: prod,
      variant: varName,
      basePrice,
      isDefault,
      taxable,
      requiresPreparation,
      modifierGroups,
      ...(sortOrder === undefined ? {} : { sortOrder }),
      status,
    });
  }

  // Produk = produk dari `sku`; baris baru ikut produk bernama sama (kategori, produk) di file atau di katalog.
  const pidOfName = new Map<string, string>();
  for (const r of valid) {
    const pid = r.sku ? varBySku.get(r.sku)?.productId : undefined;
    if (pid) pidOfName.set(prodKey(r.category, r.product), pid);
  }
  const products = groupBy(valid, (r) => {
    const name = prodKey(r.category, r.product);
    const pid = r.sku
      ? varBySku.get(r.sku)?.productId
      : (pidOfName.get(name) ?? prodByName.get(name));
    return pid ? `id:${pid}` : `new:${name}`;
  });

  const summary: CatalogImportSummary = { created: 0, updated: 0, archived: 0, unchanged: 0 };
  const catPlan = new Map<
    string,
    { id: string; name: string; sortOrder: number; status: Status; isNew: boolean; dirty: boolean }
  >();
  const takenSkus = new Set(varBySku.keys());
  const prodWrites: {
    id: string;
    isNew: boolean;
    vals: Omit<typeof product.$inferInsert, 'tenantId'>;
  }[] = [];
  const varWrites: {
    before: Variant | undefined;
    after: Omit<Variant, 'tenantId' | 'createdAt' | 'updatedAt'>;
  }[] = [];
  const linkChanges: ModifierChanges['links'] = [];
  const promote: string[] = [];
  for (const [key, gRows] of products) {
    const [base] = gRows;
    if (!base) continue;
    checkMismatch(base, gRows.slice(1), PRODUCT_CHECKS, 'PRODUCT_FIELDS_MISMATCH', errors);
    const before = key.startsWith('id:') ? prodById.get(key.slice(3)) : undefined;
    const prodId = before?.id ?? uuidv7();

    // Tepat satu varian default di antara varian aktif (yang di file + yang tidak disebut file).
    const inFile = new Set(gRows.map((r) => r.sku));
    const untouched = vars.filter(
      (v) => v.productId === before?.id && v.status === 'active' && !inFile.has(v.sku),
    );
    const activeIn = gRows.filter((r) => r.status === 'active');
    const defaultsIn = activeIn.filter((r) => r.isDefault);
    const defaults = untouched.filter((v) => v.isDefault).length + defaultsIn.length;
    if (defaults > 1)
      for (const r of defaultsIn)
        errors.push({ row: r.row, column: 'is_default_variant', code: 'DEFAULT_VARIANT_MULTIPLE' });
    const autoDefault = defaults === 0 ? activeIn[0]?.row : undefined;
    if (defaults === 0 && !activeIn.length && untouched[0]) promote.push(untouched[0].id);
    const status: Status = activeIn.length + untouched.length > 0 ? 'active' : 'archived';

    // Kategori dicocokkan tanpa beda huruf besar/kecil; baru dibuat dari namanya, tidak pernah dihapus.
    const cKey = base.category.toLowerCase();
    let cat = catPlan.get(cKey);
    if (!cat) {
      const ex = catByName.get(cKey);
      const sortOrder = base.sortOrder ?? ex?.sortOrder ?? 0;
      const cStatus = status === 'active' ? 'active' : (ex?.status ?? 'active');
      cat = {
        id: ex?.id ?? uuidv7(),
        name: ex?.name ?? base.category,
        sortOrder,
        status: cStatus,
        isNew: !ex,
        dirty: ex?.sortOrder !== sortOrder || ex.status !== cStatus,
      };
      catPlan.set(cKey, cat);
    } else if (status === 'active' && cat.status === 'archived') {
      cat.status = 'active';
      cat.dirty = true;
    }

    const vals = {
      categoryId: cat.id,
      name: base.product,
      taxable: base.taxable,
      requiresPreparation: base.requiresPreparation,
      status,
    };
    const prodChanged = PROD_FIELDS.some((k) => before?.[k] !== vals[k]);
    if (prodChanged) prodWrites.push({ id: prodId, isNew: !before, vals });
    const oldLinks = (linksOf.get(prodId) ?? []).map((l) => l.code);
    const linksChanged = oldLinks.join('|') !== base.modifierGroups.join('|');
    if (linksChanged) linkChanges.push({ productId: prodId, groupCodes: base.modifierGroups });

    for (const r of gRows) {
      const prev = r.sku === undefined ? undefined : varBySku.get(r.sku);
      const after = {
        id: prev?.id ?? uuidv7(),
        productId: prodId,
        sku: prev?.sku ?? serverCode('V', takenSkus),
        name: r.variant,
        basePrice: r.basePrice,
        isDefault: r.status === 'active' && (r.isDefault || r.row === autoDefault),
        status: r.status,
      };
      const changed = VAR_FIELDS.some((k) => prev?.[k] !== after[k]);
      if (changed) varWrites.push({ before: prev, after });
      if (!prev) summary.created++;
      else if (prev.status === 'active' && r.status === 'archived') summary.archived++;
      else if (changed || prodChanged || linksChanged) summary.updated++;
      else summary.unchanged++;
    }
  }
  throwIfCsvErrors(errors);

  const dirtyCats = [...catPlan.values()].filter((c) => c.dirty);
  const writes = dirtyCats.length + prodWrites.length + varWrites.length;
  if (dryRun || writes + linkChanges.length + promote.length === 0)
    return { applied: false, summary };

  await bumpVersionOnce(tx, 'csv_import');
  const now = sql`now()`;
  for (const { id, name, sortOrder, status, isNew } of dirtyCats)
    if (isNew) await tx.insert(category).values({ id, tenantId: TENANT, name, sortOrder, status });
    else
      await tx
        .update(category)
        .set({ sortOrder, status, updatedAt: now })
        .where(eq(category.id, id));
  for (const { id, isNew, vals } of prodWrites)
    if (isNew) await tx.insert(product).values({ id, tenantId: TENANT, ...vals });
    else
      await tx
        .update(product)
        .set({ ...vals, updatedAt: now })
        .where(eq(product.id, id));
  for (const { before, after: v } of varWrites)
    if (!before) await tx.insert(variant).values({ ...v, tenantId: TENANT });
    else
      await tx
        .update(variant)
        .set({
          name: v.name,
          basePrice: v.basePrice,
          isDefault: v.isDefault,
          status: v.status,
          updatedAt: now,
        })
        .where(eq(variant.id, v.id));
  for (const id of promote)
    await tx.update(variant).set({ isDefault: true, updatedAt: now }).where(eq(variant.id, id));
  if (linkChanges.length) {
    const res = await ModifierWriter.apply(tx, { groups: [], links: linkChanges });
    if (res.errors.length) throw new Error('invarian impor menu: tautan modifier ditolak');
  }

  for (const { before, after } of varWrites)
    if (before && (before.basePrice !== after.basePrice || before.name !== after.name))
      await audit.record(tx, {
        action: 'catalog.variant.update',
        entityType: 'catalog.variant',
        entityId: after.id,
        before: varView(before),
        after: varView(after),
      });
  await audit.record(tx, {
    action: 'catalog.import',
    entityType: 'tenant',
    entityId: tenantId,
    after: { kind: 'menu', summary, sha256 },
  });
  return { applied: true, summary };
}
