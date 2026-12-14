import { MENU_CSV_COLUMNS, MODIFIER_CSV_COLUMNS, toCsv } from '@seduhin/contracts';
import type { CsvDelimiter } from '@seduhin/contracts';
import { and, asc, eq } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import {
  category,
  modifierGroup,
  modifierOption,
  product,
  productModifierGroup,
  variant,
} from '../infra/schema.js';

const yn = (b: boolean) => (b ? 'ya' : 'tidak');

/** Ekspor `menu.csv` tenant konteks `tx` (semua varian active & archived, urut kategori → produk → harga). */
export async function exportMenuCsv(tx: Tx, delimiter: CsvDelimiter): Promise<string> {
  const rows = await tx
    .select({ v: variant, p: product, c: category })
    .from(variant)
    .innerJoin(
      product,
      and(eq(product.tenantId, variant.tenantId), eq(product.id, variant.productId)),
    )
    .innerJoin(
      category,
      and(eq(category.tenantId, product.tenantId), eq(category.id, product.categoryId)),
    )
    .orderBy(
      asc(category.sortOrder),
      asc(category.name),
      asc(product.name),
      asc(variant.basePrice),
      asc(variant.name),
      asc(variant.sku),
    );
  const links = await tx
    .select({ productId: productModifierGroup.productId, code: modifierGroup.code })
    .from(productModifierGroup)
    .innerJoin(
      modifierGroup,
      and(
        eq(modifierGroup.tenantId, productModifierGroup.tenantId),
        eq(modifierGroup.id, productModifierGroup.groupId),
        eq(modifierGroup.status, 'active'),
      ),
    )
    .where(eq(productModifierGroup.status, 'active'))
    .orderBy(
      asc(productModifierGroup.sortOrder),
      asc(modifierGroup.sortOrder),
      asc(modifierGroup.id),
    );
  const groupsOf = new Map<string, string[]>();
  for (const l of links) groupsOf.set(l.productId, [...(groupsOf.get(l.productId) ?? []), l.code]);
  return toCsv(
    [
      MENU_CSV_COLUMNS,
      ...rows.map(({ v, p, c }) => [
        v.sku,
        c.name,
        p.name,
        v.name,
        v.basePrice.toString(),
        yn(v.isDefault),
        yn(p.taxable),
        yn(p.requiresPreparation),
        (groupsOf.get(p.id) ?? []).join('|'),
        String(c.sortOrder),
        v.status,
      ]),
    ],
    delimiter,
  );
}

/** Ekspor `modifier.csv` tenant konteks `tx` (semua grup & opsi active & archived, urut tampil). */
export async function exportModifierCsv(tx: Tx, delimiter: CsvDelimiter): Promise<string> {
  const rows = await tx
    .select({ g: modifierGroup, o: modifierOption })
    .from(modifierOption)
    .innerJoin(
      modifierGroup,
      and(
        eq(modifierGroup.tenantId, modifierOption.tenantId),
        eq(modifierGroup.id, modifierOption.groupId),
      ),
    )
    .orderBy(
      asc(modifierGroup.sortOrder),
      asc(modifierGroup.name),
      asc(modifierGroup.code),
      asc(modifierOption.sortOrder),
      asc(modifierOption.name),
      asc(modifierOption.code),
    );
  return toCsv(
    [
      MODIFIER_CSV_COLUMNS,
      ...rows.map(({ g, o }) => [
        g.code,
        g.name,
        String(g.minSelect),
        String(g.maxSelect),
        String(g.maxQtyPerOption),
        String(g.sortOrder),
        o.code,
        o.name,
        o.priceDelta.toString(),
        yn(o.isDefault),
        String(o.sortOrder),
        o.status,
      ]),
    ],
    delimiter,
  );
}
