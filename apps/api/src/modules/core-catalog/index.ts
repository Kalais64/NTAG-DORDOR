// Facade publik core-catalog. Modul lain (core-pos), seed, dan akar komposisi hanya mengimpor dari sini.
import { posMenu } from './application/pos-menu.js';
import { variantsForSale } from './application/variants-for-sale.js';

export type { PosMenu } from './application/pos-menu.js';
export type { VariantForSale, VariantsForSale } from './application/variants-for-sale.js';

/** Facade sinkron core-catalog; dipanggil di dalam transaksi `withTenant` pemanggil (`tx`), tenant dari RLS. */
export const CoreCatalog = {
  /** Menu POS tenant (kategori + produk + varian aktif), CORE_CATALOG-001. */
  posMenu,
  /** Salinan varian untuk order + daftar ID yang tidak bisa dijual (dipakai CORE_POS-002). */
  variantsForSale,
} as const;
