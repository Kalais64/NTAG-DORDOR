import type { PosCategory, PosProduct } from '@seduhin/contracts';
import { and, asc, eq } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { category, product, variant } from '../infra/schema.js';
import { modifierGroupsByProduct } from './modifier-groups-for.js';

export interface PosMenu {
  categories: PosCategory[];
  products: PosProduct[];
}

/**
 * `CoreCatalog.posMenu(tx)`: menu tenant konteks `tx` (RLS) untuk POS. Hanya kategori, produk, dan varian `active`
 * (produk di kategori arsip ikut tersembunyi); produk tanpa varian aktif tidak dikirim (kontrak: ≥1 varian).
 * Urutan: kategori `sort_order` → nama; produk nama; varian harga → nama (ERD belum punya urutan varian).
 * Harga = `base_price` (harga per outlet di luar scope E1). `modifierGroups` (CORE_CATALOG-004) = grup aktif produk
 * (`modifierGroupsByProduct`), tanpa `code`; grup tanpa opsi aktif tidak dikirim (kontrak: ≥1 opsi).
 */
export async function posMenu(tx: Tx): Promise<PosMenu> {
  const categories = await tx
    .select({ id: category.id, name: category.name, sortOrder: category.sortOrder })
    .from(category)
    .where(eq(category.status, 'active'))
    .orderBy(asc(category.sortOrder), asc(category.name), asc(category.id));

  const rows = await tx
    .select({
      productId: product.id,
      categoryId: product.categoryId,
      productName: product.name,
      taxable: product.taxable,
      variantId: variant.id,
      variantName: variant.name,
      price: variant.basePrice,
      isDefault: variant.isDefault,
    })
    .from(variant)
    .innerJoin(
      product,
      and(eq(product.tenantId, variant.tenantId), eq(product.id, variant.productId)),
    )
    .innerJoin(
      category,
      and(eq(category.tenantId, product.tenantId), eq(category.id, product.categoryId)),
    )
    .where(
      and(
        eq(variant.status, 'active'),
        eq(product.status, 'active'),
        eq(category.status, 'active'),
      ),
    )
    .orderBy(
      asc(product.name),
      asc(product.id),
      asc(variant.basePrice),
      asc(variant.name),
      asc(variant.id),
    );

  const products = new Map<string, PosProduct>();
  for (const r of rows) {
    let p = products.get(r.productId);
    if (!p) {
      p = {
        id: r.productId,
        categoryId: r.categoryId,
        name: r.productName,
        taxable: r.taxable,
        variants: [],
        modifierGroups: [],
      };
      products.set(r.productId, p);
    }
    p.variants.push({
      id: r.variantId,
      name: r.variantName,
      price: r.price,
      isDefault: r.isDefault,
    });
  }
  const groups = await modifierGroupsByProduct(tx, [...products.keys()]);
  for (const p of products.values())
    p.modifierGroups = (groups.get(p.id) ?? [])
      .filter((g) => g.options.length > 0)
      .map((g) => ({
        id: g.id,
        name: g.name,
        minSelect: g.minSelect,
        maxSelect: g.maxSelect,
        maxQtyPerOption: g.maxQtyPerOption,
        options: g.options.map((o) => ({
          id: o.id,
          name: o.name,
          priceDelta: o.priceDelta,
          isDefault: o.isDefault,
        })),
      }));
  return { categories, products: [...products.values()] };
}
