import type { Rupiah } from '@seduhin/contracts';
import { and, eq, inArray } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { category, product, variant } from '../infra/schema.js';

/** Salinan data jual satu varian untuk baris order (snapshot nama/harga/pajak, BR-04-2). */
export interface VariantForSale {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string;
  price: Rupiah;
  taxable: boolean;
}

export interface VariantsForSale {
  /** Urut sesuai kemunculan pertama di input; ID ganda hanya muncul sekali. */
  found: VariantForSale[];
  /** Tidak ada, diarsipkan (varian/produk/kategori), atau milik tenant lain (RLS menyembunyikannya). */
  missing: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `CoreCatalog.variantsForSale(tx, ids)`: varian yang boleh dijual di tenant konteks `tx`. Aturan "boleh dijual" sama
 * dengan `posMenu` (varian, produk, kategori `active`), jadi yang tampil di POS = yang diterima server.
 * String bukan UUID dianggap `missing` (tidak dikirim ke Postgres).
 */
export async function variantsForSale(tx: Tx, ids: readonly string[]): Promise<VariantsForSale> {
  const unique = [...new Set(ids)];
  const valid = unique.filter((id) => UUID.test(id));
  const rows =
    valid.length === 0
      ? []
      : await tx
          .select({
            variantId: variant.id,
            productId: product.id,
            productName: product.name,
            variantName: variant.name,
            price: variant.basePrice,
            taxable: product.taxable,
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
              inArray(variant.id, valid),
              eq(variant.status, 'active'),
              eq(product.status, 'active'),
              eq(category.status, 'active'),
            ),
          );
  const byId = new Map(rows.map((r) => [r.variantId.toLowerCase(), r]));
  const found: VariantForSale[] = [];
  const missing: string[] = [];
  for (const id of unique) {
    const row = byId.get(id.toLowerCase());
    if (row) found.push(row);
    else missing.push(id);
  }
  return { found, missing };
}
