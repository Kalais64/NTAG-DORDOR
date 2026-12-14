import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
  CSV_IMPORT_MAX_BYTES,
  CSV_IMPORT_MAX_ERRORS,
  CSV_IMPORT_MAX_ROWS,
  CsvSyntaxError,
  MENU_CSV_COLUMNS,
  RupiahCodec,
  parseCsv,
  toCsv,
} from '@seduhin/contracts';
import type { CsvDelimiter, CsvImportResponse } from '@seduhin/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { audit } from '../../../platform/audit/index.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { uuidv7 } from '../../../platform/db/uuidv7.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { mapHeader } from '../domain/csv-values.js';
import type { RowIssue } from '../domain/csv-values.js';
import { parseMenuRows, planMenuImport } from '../domain/menu-csv-plan.js';
import type { CatalogState, MenuPlan, StateVariant } from '../domain/menu-csv-plan.js';
import { serverCode } from '../domain/server-code.js';
import {
  category,
  modifierGroup,
  product,
  productModifierGroup,
  variant,
} from '../infra/schema.js';
import { bumpVersionOnce, lockCatalogWrite } from './catalog-version.js';
import { ModifierWriter } from './modifier-writer.js';

const TENANT = sql`platform.current_tenant_id()`;
const yesNo = (v: boolean) => (v ? 'ya' : 'tidak');

/** Tautan `active` produk → kode grup `active`, urut tampil. */
async function activeGroupCodes(tx: Tx) {
  const rows = await tx
    .select({ productId: productModifierGroup.productId, code: modifierGroup.code })
    .from(productModifierGroup)
    .innerJoin(modifierGroup, eq(modifierGroup.id, productModifierGroup.groupId))
    .where(and(eq(productModifierGroup.status, 'active'), eq(modifierGroup.status, 'active')))
    .orderBy(asc(productModifierGroup.sortOrder), asc(productModifierGroup.id));
  const byProduct = new Map<string, string[]>();
  for (const r of rows) byProduct.set(r.productId, [...(byProduct.get(r.productId) ?? []), r.code]);
  return byProduct;
}

async function loadState(tx: Tx): Promise<CatalogState> {
  const categories = await tx
    .select({ id: category.id, name: category.name, sortOrder: category.sortOrder })
    .from(category);
  const products = await tx.select().from(product);
  const variants = await tx.select().from(variant);
  const groups = await tx
    .select({ code: modifierGroup.code })
    .from(modifierGroup)
    .where(eq(modifierGroup.status, 'active'));
  const links = await activeGroupCodes(tx);
  return {
    categories,
    products: products.map((p) => ({
      id: p.id,
      categoryId: p.categoryId,
      name: p.name,
      taxable: p.taxable,
      requiresPreparation: p.requiresPreparation,
      status: p.status,
      groups: links.get(p.id) ?? [],
    })),
    variants: variants.map((v) => ({
      id: v.id,
      productId: v.productId,
      sku: v.sku,
      name: v.name,
      basePrice: v.basePrice,
      isDefault: v.isDefault,
      status: v.status,
    })),
    activeGroupCodes: new Set(groups.map((g) => g.code)),
  };
}

const variantView = (v: Pick<StateVariant, 'sku' | 'name' | 'basePrice' | 'status'>) => ({
  sku: v.sku,
  name: v.name,
  basePrice: z.encode(RupiahCodec, v.basePrice),
  status: v.status,
});

/** Tulis rencana (satu transaksi, tanpa DELETE): kategori → produk → varian → tautan grup → audit. */
async function applyPlan(tx: Tx, plan: MenuPlan, file: { sha256: string }): Promise<void> {
  await bumpVersionOnce(tx, 'csv_import');
  const now = sql`now()`;
  const categoryIds = new Map<string, string>();
  const [{ top } = { top: 0 }] = await tx
    .select({ top: sql<number>`coalesce(max(${category.sortOrder}), 0)::int` })
    .from(category);
  for (const [i, c] of plan.newCategories.entries()) {
    const id = uuidv7();
    categoryIds.set(c.key, id);
    await tx
      .insert(category)
      .values({ id, tenantId: TENANT, name: c.name, sortOrder: top + i + 1 });
  }
  const taken = new Set((await tx.select({ sku: variant.sku }).from(variant)).map((v) => v.sku));
  const links: { productId: string; groupCodes: string[] }[] = [];
  const variantAudits: {
    id: string;
    before?: ReturnType<typeof variantView>;
    after: ReturnType<typeof variantView>;
  }[] = [];
  for (const p of plan.products) {
    const productId = p.id ?? uuidv7();
    const categoryId = p.categoryId ?? categoryIds.get(p.categoryKey);
    if (categoryId === undefined) throw new Error('kategori rencana impor tidak ditemukan');
    const fields = {
      categoryId,
      name: p.name,
      taxable: p.taxable,
      requiresPreparation: p.requiresPreparation,
      status: p.status,
    };
    if (!p.id) await tx.insert(product).values({ id: productId, tenantId: TENANT, ...fields });
    else if (p.fieldsChanged)
      await tx
        .update(product)
        .set({ ...fields, updatedAt: now })
        .where(eq(product.id, productId));
    for (const v of p.variants.filter((x) => x.changed)) {
      const fields = {
        name: v.name,
        basePrice: v.price,
        isDefault: v.isDefault,
        status: v.status,
      };
      const id = v.before?.id ?? uuidv7();
      const sku = v.before?.sku ?? serverCode('V', taken);
      if (v.before)
        await tx
          .update(variant)
          .set({ ...fields, updatedAt: now })
          .where(eq(variant.id, id));
      else await tx.insert(variant).values({ id, tenantId: TENANT, productId, sku, ...fields });
      const after = variantView({ sku, name: v.name, basePrice: v.price, status: v.status });
      if (v.before?.name !== v.name || v.before.basePrice !== v.price)
        variantAudits.push({ id, ...(v.before ? { before: variantView(v.before) } : {}), after });
    }
    if (p.groupsChanged) links.push({ productId, groupCodes: p.groups });
  }
  if (links.length > 0) {
    const res = await ModifierWriter.apply(tx, { groups: [], links });
    if (res.errors.length > 0) throw new Error('tautan grup modifier ditolak setelah validasi');
  }
  for (const a of variantAudits)
    await audit.record(tx, {
      action: 'catalog.variant.update',
      entityType: 'catalog.variant',
      entityId: a.id,
      ...(a.before && { before: a.before }),
      after: a.after,
    });
  await audit.record(tx, {
    action: 'catalog.import',
    entityType: 'catalog.import',
    entityId: file.sha256,
    after: { file: 'menu', ...plan.summary, sha256: file.sha256 },
  });
}

/** Galat file/baris → 422 `CSV_INVALID` (≤100 pertama, urut baris, + jumlah seluruhnya). */
function invalid(issues: readonly RowIssue[]): ApiException<'CSV_INVALID'> {
  const sorted = [...issues].sort((a, b) => a.row - b.row);
  return new ApiException('CSV_INVALID', 'Isi file CSV tidak valid', {
    errors: sorted.slice(0, CSV_IMPORT_MAX_ERRORS),
    total: sorted.length,
  });
}

/**
 * Ekspor/impor `menu.csv` (CORE_CATALOG-002, BR-02-13): satu baris per varian, upsert dengan kunci `sku`, tanpa hapus.
 * Tenant dari token (`withTenant`/RLS); izin `catalog.manage` cakupan tenant diperiksa guard, bukan di sini.
 */
@Injectable()
export class MenuCsv {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  /** Seluruh varian tenant (semua status) → CSV; urutan sama dengan menu POS (kategori, produk, harga, nama). */
  exportCsv(p: BackofficePrincipal, delimiter: CsvDelimiter): Promise<string> {
    return this.db.withTenant(p.ctx, async (tx) => {
      const rows = await tx
        .select({
          productId: product.id,
          sku: variant.sku,
          category: category.name,
          product: product.name,
          variant: variant.name,
          price: variant.basePrice,
          isDefault: variant.isDefault,
          taxable: product.taxable,
          requiresPreparation: product.requiresPreparation,
          status: variant.status,
        })
        .from(variant)
        .innerJoin(product, eq(product.id, variant.productId))
        .innerJoin(category, eq(category.id, product.categoryId))
        .orderBy(
          asc(category.sortOrder),
          asc(category.name),
          asc(category.id),
          asc(product.name),
          asc(product.id),
          asc(variant.basePrice),
          asc(variant.name),
          asc(variant.id),
        );
      const groups = await activeGroupCodes(tx);
      const position = new Map<string, number>();
      const lines = rows.map((r) => {
        const n = (position.get(r.productId) ?? 0) + 1;
        position.set(r.productId, n);
        return [
          r.sku,
          r.category,
          r.product,
          r.variant,
          String(r.price),
          yesNo(r.isDefault && r.status === 'active'),
          yesNo(r.taxable),
          yesNo(r.requiresPreparation),
          (groups.get(r.productId) ?? []).join('|'),
          String(n),
          r.status,
        ];
      });
      return toCsv([[...MENU_CSV_COLUMNS], ...lines], delimiter);
    });
  }

  /**
   * Validasi seluruh file lalu terapkan dalam satu transaksi (semua atau tidak sama sekali). `dryRun` = ringkasan tanpa
   * tulisan/audit/kunci. Tanpa perubahan → ringkasan semua `unchanged`, tanpa versi/event/audit.
   */
  async importCsv(
    p: BackofficePrincipal,
    text: string,
    dryRun: boolean,
  ): Promise<CsvImportResponse> {
    if (Buffer.byteLength(text, 'utf8') > CSV_IMPORT_MAX_BYTES)
      throw new ApiException('CSV_TOO_LARGE', 'File CSV lebih dari 1 MB');
    let csv;
    try {
      csv = parseCsv(text);
    } catch (e) {
      if (e instanceof CsvSyntaxError)
        throw invalid([{ row: e.line, column: '', code: 'CSV_MALFORMED' }]);
      throw e;
    }
    const index = mapHeader(csv.header, MENU_CSV_COLUMNS);
    if (!index)
      throw new ApiException('CSV_HEADER_INVALID', 'Header CSV tidak sesuai kolom menu.csv');
    if (csv.rows.length > CSV_IMPORT_MAX_ROWS)
      throw new ApiException('CSV_TOO_LARGE', 'File CSV lebih dari 2.000 baris data');
    const { rows, issues: cellIssues } = parseMenuRows(csv, index);
    const sha256 = createHash('sha256').update(text, 'utf8').digest('hex');

    return this.db.withTenant(p.ctx, async (tx) => {
      // Penulis katalog diserialkan (`catalog.write:<tenant>`) sebelum keadaan dibaca; pratinjau tidak menulis, tanpa kunci.
      if (!dryRun) await lockCatalogWrite(tx);
      const { plan, issues } = planMenuImport(rows, await loadState(tx));
      if (cellIssues.length + issues.length > 0) throw invalid([...cellIssues, ...issues]);
      if (dryRun) return { applied: false, summary: plan.summary };
      if (plan.products.length > 0) await applyPlan(tx, plan, { sha256 });
      return { applied: true, summary: plan.summary };
    });
  }
}
