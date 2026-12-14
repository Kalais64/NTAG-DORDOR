import {
  CsvCategoryNameSchema,
  CsvItemNameSchema,
  MENU_CSV_COLUMNS,
  RupiahCodec,
} from '@seduhin/contracts';
import type { CatalogImportResponse, CatalogImportSummary, CsvRowError } from '@seduhin/contracts';
import { asc, eq, sql } from 'drizzle-orm';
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
  serverSku,
  throwIfCsvErrors,
} from './catalog-import-parse.js';
import { bumpVersionOnce, lockCatalogWrite } from './catalog-version.js';
import { ModifierWriter } from './modifier-writer.js';

const TENANT = sql`platform.current_tenant_id()`;
const varView = (v: { sku: string; name: string; basePrice: bigint; status: string }) => ({
  sku: v.sku,
  name: v.name,
  basePrice: z.encode(RupiahCodec, v.basePrice),
  status: v.status,
});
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
  status: 'active' | 'archived';
}

/** Impor `menu.csv` (CORE_CATALOG-002): validasi semua baris, upsert idempoten per `sku`, tautan modifier, audit. */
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
  const activeGroups = await tx
    .select({ id: modifierGroup.id, code: modifierGroup.code })
    .from(modifierGroup)
    .where(eq(modifierGroup.status, 'active'));
  const activeLinks = await tx
    .select({ productId: productModifierGroup.productId, groupId: productModifierGroup.groupId })
    .from(productModifierGroup)
    .where(eq(productModifierGroup.status, 'active'))
    .orderBy(asc(productModifierGroup.sortOrder), asc(productModifierGroup.id));

  const catById = new Map(cats.map((c) => [c.id, c]));
  const catByLower = new Map(cats.map((c) => [c.name.toLowerCase(), c]));
  const prodById = new Map(prods.map((p) => [p.id, p]));
  const prodByName = new Map(
    prods.map((p) => [prodKey(catById.get(p.categoryId)?.name ?? '', p.name), p]),
  );
  const varBySku = new Map(vars.map((v) => [v.sku, v]));
  const varsByProd = groupBy(vars, (v) => v.productId);
  const activeGroupCodes = new Set(activeGroups.map((g) => g.code));
  const groupCodeById = new Map(activeGroups.map((g) => [g.id, g.code]));
  const linksByProd = new Map<string, string[]>();
  for (const l of activeLinks) {
    const c = groupCodeById.get(l.groupId);
    if (c) linksByProd.set(l.productId, [...(linksByProd.get(l.productId) ?? []), c]);
  }

  const errors: CsvRowError[] = [];
  const validRows: MenuRow[] = [];
  const seenSkus = new Set<string>();
  for (const r of rows) {
    if (r.cells.length !== MENU_CSV_COLUMNS.length) {
      errors.push({ row: r.rowNumber, column: 'row', code: 'ROW_MALFORMED' });
      continue;
    }
    const startErrs = errors.length;
    const rd = rowReader(r, index, errors);
    const sku = rd.code('sku');
    if (typeof sku === 'string') {
      if (seenSkus.has(sku)) rd.err('sku', 'DUPLICATE_SKU');
      else seenSkus.add(sku);
      if (!varBySku.has(sku)) rd.err('sku', 'SKU_NOT_FOUND');
    }
    const cat = rd.text('category', CsvCategoryNameSchema);
    const prod = rd.text('product', CsvItemNameSchema);
    const varName = rd.text('variant', CsvItemNameSchema);
    const basePrice = rd.rupiah('base_price');
    const isDefault = rd.bool('is_default_variant', false);
    const taxable = rd.bool('taxable', true);
    const requiresPreparation = rd.bool('requires_preparation', true);
    const modifierGroups: string[] = [];
    if (rd.raw('modifier_groups')) {
      const seenG = new Set<string>();
      for (const tok of rd.raw('modifier_groups').split('|')) {
        const g = tok.trim();
        if (!g || !activeGroupCodes.has(g)) rd.err('modifier_groups', 'GROUP_CODE_UNKNOWN');
        else if (seenG.has(g)) rd.err('modifier_groups', 'DUPLICATE_CODE');
        else {
          seenG.add(g);
          modifierGroups.push(g);
        }
      }
    }
    const sortOrder = rd.optInt('sort_order');
    const status = rd.status('status');
    if (errors.length === startErrs && cat && prod && varName && basePrice !== null && status)
      validRows.push({
        row: r.rowNumber,
        ...(typeof sku === 'string' ? { sku } : {}),
        category: cat,
        product: prod,
        variant: varName,
        basePrice,
        isDefault: Boolean(isDefault),
        taxable: Boolean(taxable),
        requiresPreparation: Boolean(requiresPreparation),
        modifierGroups,
        ...(typeof sortOrder === 'number' ? { sortOrder } : {}),
        status,
      });
  }

  // Kelompokkan per produk (`sku` existing dulu, lalu `(category, product)` case-insensitive untuk baris baru).
  const aliasPid = new Map<string, string>();
  const existingPidOf = new Map<string, string>();
  for (const r of validRows) {
    const pid = r.sku ? varBySku.get(r.sku)?.productId : undefined;
    if (pid) aliasPid.set(prodKey(r.category, r.product), pid);
  }
  const groups = groupBy(validRows, (r) => {
    const pid = r.sku
      ? varBySku.get(r.sku)?.productId
      : (aliasPid.get(prodKey(r.category, r.product)) ??
        prodByName.get(prodKey(r.category, r.product))?.id);
    if (!pid) return `new:${prodKey(r.category, r.product)}`;
    existingPidOf.set(`id:${pid}`, pid);
    return `id:${pid}`;
  });

  const defaultByRow = new Map<number, boolean>();
  const promoteUntouched = new Map<string, string>();
  const prodStatus = new Map<string, 'active' | 'archived'>();
  for (const [gKey, gRows] of groups) {
    const base = gRows[0];
    if (!base) continue;
    checkMismatch(
      base,
      gRows.slice(1),
      [
        ['category', (x) => x.category],
        ['product', (x) => x.product],
        ['taxable', (x) => x.taxable],
        ['requires_preparation', (x) => x.requiresPreparation],
        ['modifier_groups', (x) => x.modifierGroups.join('|')],
      ],
      'PRODUCT_FIELDS_MISMATCH',
      errors,
    );
    const touchedIds = new Set(
      gRows.flatMap((r) => (r.sku && varBySku.get(r.sku) ? [varBySku.get(r.sku)?.id ?? ''] : [])),
    );
    const pid = existingPidOf.get(gKey);
    const actUn = (pid ? (varsByProd.get(pid) ?? []) : []).filter(
      (v) => !touchedIds.has(v.id) && v.status === 'active',
    );
    const actIn = gRows.filter((r) => r.status === 'active');
    for (const r of gRows) defaultByRow.set(r.row, r.status === 'active' && r.isDefault);
    const defIn = actIn.filter((r) => r.isDefault);
    const defCount = actUn.filter((v) => v.isDefault).length + defIn.length;
    if (defCount > 1)
      for (const r of defIn)
        errors.push({ row: r.row, column: 'is_default_variant', code: 'DEFAULT_VARIANT_MULTIPLE' });
    else if (defCount === 0) {
      const firstIn = [...actIn].sort(
        (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.row - b.row,
      )[0];
      if (firstIn) defaultByRow.set(firstIn.row, true);
      else if (actUn[0]) promoteUntouched.set(gKey, actUn[0].id);
    }
    prodStatus.set(gKey, actIn.length + actUn.length > 0 ? 'active' : 'archived');
  }
  throwIfCsvErrors(errors);

  const summary: CatalogImportSummary = { created: 0, updated: 0, archived: 0, unchanged: 0 };
  const catPlan = new Map<
    string,
    {
      id: string;
      name: string;
      sortOrder: number;
      status: 'active' | 'archived';
      isNew: boolean;
      dirty: boolean;
    }
  >();
  for (const [gKey, gRows] of groups) {
    const base = gRows[0];
    if (!base) continue;
    const cKey = base.category.toLowerCase();
    const ex = catByLower.get(cKey);
    const needActive = prodStatus.get(gKey) === 'active';
    const prev = catPlan.get(cKey);
    if (!prev) {
      const sortOrder = base.sortOrder ?? ex?.sortOrder ?? 0;
      const status = needActive ? 'active' : (ex?.status ?? 'active');
      catPlan.set(cKey, {
        id: ex?.id ?? uuidv7(),
        name: ex?.name ?? base.category,
        sortOrder,
        status,
        isNew: !ex,
        dirty: ex?.sortOrder !== sortOrder || ex.status !== status,
      });
    } else if (needActive && prev.status === 'archived') {
      prev.status = 'active';
      prev.dirty = true;
    }
  }

  const takenSkus = new Set(varBySku.keys());
  const prodWrites: {
    id: string;
    isNew: boolean;
    vals: {
      categoryId: string;
      name: string;
      taxable: boolean;
      requiresPreparation: boolean;
      status: 'active' | 'archived';
    };
  }[] = [];
  const varWrites: {
    id: string;
    productId: string;
    sku: string;
    name: string;
    basePrice: bigint;
    isDefault: boolean;
    status: 'active' | 'archived';
    before?: (typeof vars)[number];
  }[] = [];
  const linkChanges: { productId: string; groupCodes: string[] }[] = [];

  for (const [gKey, gRows] of groups) {
    const base = gRows[0];
    const cat = base ? catPlan.get(base.category.toLowerCase()) : undefined;
    if (!base || !cat) continue;
    const pid = existingPidOf.get(gKey);
    const beforeProd = pid ? prodById.get(pid) : undefined;
    const prodId = beforeProd?.id ?? uuidv7();
    const vals = {
      categoryId: cat.id,
      name: base.product,
      taxable: base.taxable,
      requiresPreparation: base.requiresPreparation,
      status: prodStatus.get(gKey) ?? ('active' as const),
    };
    const prodChanged =
      beforeProd?.categoryId !== vals.categoryId ||
      beforeProd.name !== vals.name ||
      beforeProd.taxable !== vals.taxable ||
      beforeProd.requiresPreparation !== vals.requiresPreparation ||
      beforeProd.status !== vals.status;
    if (prodChanged) prodWrites.push({ id: prodId, isNew: !beforeProd, vals });
    const linksChanged =
      (beforeProd ? (linksByProd.get(beforeProd.id) ?? []) : []).join('|') !==
      base.modifierGroups.join('|');
    if (linksChanged) linkChanges.push({ productId: prodId, groupCodes: base.modifierGroups });

    for (const r of gRows) {
      const isDefault = defaultByRow.get(r.row) ?? false;
      if (r.sku === undefined) {
        summary.created++;
        varWrites.push({
          id: uuidv7(),
          productId: prodId,
          sku: serverSku(takenSkus),
          name: r.variant,
          basePrice: r.basePrice,
          isDefault,
          status: r.status,
        });
        continue;
      }
      const before = varBySku.get(r.sku);
      if (!before) continue;
      const varChanged =
        before.name !== r.variant ||
        before.basePrice !== r.basePrice ||
        before.isDefault !== isDefault ||
        before.status !== r.status;
      if (varChanged)
        varWrites.push({
          id: before.id,
          productId: prodId,
          sku: before.sku,
          name: r.variant,
          basePrice: r.basePrice,
          isDefault,
          status: r.status,
          before,
        });
      if (before.status === 'active' && r.status === 'archived') summary.archived++;
      else if (varChanged || prodChanged || linksChanged) summary.updated++;
      else summary.unchanged++;
    }
  }

  const dirtyCats = [...catPlan.values()].filter((c) => c.dirty);
  const changed =
    dirtyCats.length +
      prodWrites.length +
      varWrites.length +
      linkChanges.length +
      promoteUntouched.size >
    0;
  if (dryRun || !changed) return { applied: false, summary };

  await bumpVersionOnce(tx, 'csv_import');
  const now = sql`now()`;
  for (const c of dirtyCats)
    if (c.isNew)
      await tx.insert(category).values({
        id: c.id,
        tenantId: TENANT,
        name: c.name,
        sortOrder: c.sortOrder,
        status: c.status,
      });
    else
      await tx
        .update(category)
        .set({ sortOrder: c.sortOrder, status: c.status, updatedAt: now })
        .where(eq(category.id, c.id));
  for (const p of prodWrites)
    if (p.isNew) await tx.insert(product).values({ id: p.id, tenantId: TENANT, ...p.vals });
    else
      await tx
        .update(product)
        .set({ ...p.vals, updatedAt: now })
        .where(eq(product.id, p.id));
  for (const v of varWrites) {
    const vals = { name: v.name, basePrice: v.basePrice, isDefault: v.isDefault, status: v.status };
    if (!v.before)
      await tx
        .insert(variant)
        .values({ id: v.id, tenantId: TENANT, productId: v.productId, sku: v.sku, ...vals });
    else
      await tx
        .update(variant)
        .set({ ...vals, updatedAt: now })
        .where(eq(variant.id, v.id));
  }
  for (const varId of promoteUntouched.values())
    await tx.update(variant).set({ isDefault: true, updatedAt: now }).where(eq(variant.id, varId));
  if (linkChanges.length) await ModifierWriter.apply(tx, { groups: [], links: linkChanges });

  for (const v of varWrites)
    if (v.before && (v.before.basePrice !== v.basePrice || v.before.name !== v.name))
      await audit.record(tx, {
        action: 'catalog.variant.update',
        entityType: 'catalog.variant',
        entityId: v.id,
        before: varView(v.before),
        after: varView(v),
      });
  await audit.record(tx, {
    action: 'catalog.import',
    entityType: 'tenant',
    entityId: tenantId,
    after: { kind: 'menu', summary, sha256 },
  });
  return { applied: true, summary };
}
