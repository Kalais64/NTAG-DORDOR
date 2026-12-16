import type { Rupiah } from '@seduhin/contracts';
import { and, asc, eq, inArray } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { modifierGroup, modifierOption, productModifierGroup, variant } from '../infra/schema.js';

export interface ModifierOptionForSale {
  id: string;
  code: string;
  name: string;
  priceDelta: Rupiah;
  isDefault: boolean;
}

export interface ModifierGroupForSale {
  id: string;
  code: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  maxQtyPerOption: number;
  options: ModifierOptionForSale[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `CoreCatalog.modifierGroupsFor(tx, variantIds)` (CORE_CATALOG-003): grup modifier tiap varian = grup produknya
 * (tautan berlaku untuk semua varian). Hanya tautan, grup, dan opsi `active`; grup urut `sort_order` tautan lalu grup,
 * opsi urut `sort_order`. Varian yang tidak ada / milik tenant lain (RLS) tidak muncul di Map; tanpa grup = `[]`.
 */
export async function modifierGroupsFor(
  tx: Tx,
  variantIds: readonly string[],
): Promise<Map<string, ModifierGroupForSale[]>> {
  const out = new Map<string, ModifierGroupForSale[]>();
  const valid = [...new Set(variantIds)].filter((id) => UUID.test(id));
  if (valid.length === 0) return out;
  const variants = await tx
    .select({ id: variant.id, productId: variant.productId })
    .from(variant)
    .where(inArray(variant.id, valid));
  const byProduct = await modifierGroupsByProduct(
    tx,
    variants.map((v) => v.productId),
  );
  for (const v of variants) out.set(v.id, byProduct.get(v.productId) ?? []);
  return out;
}

/**
 * Grup modifier aktif per produk (aturan sama dengan `modifierGroupsFor`), dipakai juga `posMenu` (CORE_CATALOG-004).
 * Produk tanpa tautan aktif tidak muncul di Map (pemanggil memakai `[]`).
 */
export async function modifierGroupsByProduct(
  tx: Tx,
  productIdsIn: readonly string[],
): Promise<Map<string, ModifierGroupForSale[]>> {
  const productIds = [...new Set(productIdsIn)];
  const links = productIds.length
    ? await tx
        .select({
          productId: productModifierGroup.productId,
          id: modifierGroup.id,
          code: modifierGroup.code,
          name: modifierGroup.name,
          minSelect: modifierGroup.minSelect,
          maxSelect: modifierGroup.maxSelect,
          maxQtyPerOption: modifierGroup.maxQtyPerOption,
        })
        .from(productModifierGroup)
        .innerJoin(
          modifierGroup,
          and(
            eq(modifierGroup.tenantId, productModifierGroup.tenantId),
            eq(modifierGroup.id, productModifierGroup.groupId),
            eq(modifierGroup.status, 'active'),
          ),
        )
        .where(
          and(
            inArray(productModifierGroup.productId, productIds),
            eq(productModifierGroup.status, 'active'),
          ),
        )
        .orderBy(
          asc(productModifierGroup.sortOrder),
          asc(modifierGroup.sortOrder),
          asc(modifierGroup.id),
        )
    : [];
  const groups = new Map<string, ModifierGroupForSale>();
  for (const l of links)
    groups.set(l.id, {
      id: l.id,
      code: l.code,
      name: l.name,
      minSelect: l.minSelect,
      maxSelect: l.maxSelect,
      maxQtyPerOption: l.maxQtyPerOption,
      options: [],
    });
  if (groups.size > 0) {
    const options = await tx
      .select({
        groupId: modifierOption.groupId,
        id: modifierOption.id,
        code: modifierOption.code,
        name: modifierOption.name,
        priceDelta: modifierOption.priceDelta,
        isDefault: modifierOption.isDefault,
      })
      .from(modifierOption)
      .where(
        and(
          inArray(modifierOption.groupId, [...groups.keys()]),
          eq(modifierOption.status, 'active'),
        ),
      )
      .orderBy(asc(modifierOption.sortOrder), asc(modifierOption.id));
    for (const { groupId, ...o } of options) groups.get(groupId)?.options.push(o);
  }
  const out = new Map<string, ModifierGroupForSale[]>();
  for (const l of links) {
    const g = groups.get(l.id);
    if (!g) continue;
    const list = out.get(l.productId) ?? [];
    list.push(g);
    out.set(l.productId, list);
  }
  return out;
}
