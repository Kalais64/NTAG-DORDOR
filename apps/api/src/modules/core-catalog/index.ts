// Facade publik core-catalog. Modul lain (core-pos), seed, dan akar komposisi hanya mengimpor dari sini.
import { bumpVersionOnce } from './application/catalog-version.js';
import { modifierGroupsFor } from './application/modifier-groups-for.js';
import { pricesAt } from './application/prices-at.js';
import { posMenu } from './application/pos-menu.js';
import { variantsForSale } from './application/variants-for-sale.js';

export { CORE_CATALOG_DEFAULT_PERMISSIONS } from './domain/default-permissions.js';
export { CoreCatalogModule } from './core-catalog.module.js';
export type { PriceSnapshotPrices } from './domain/price-snapshot.js';
export type {
  ModifierGroupForSale,
  ModifierOptionForSale,
} from './application/modifier-groups-for.js';
export type { PosMenu } from './application/pos-menu.js';
export type { VariantForSale, VariantsForSale } from './application/variants-for-sale.js';

/** Facade sinkron core-catalog; dipanggil di dalam transaksi `withTenant` pemanggil (`tx`), tenant dari RLS. */
export const CoreCatalog = {
  /** Menu POS tenant (kategori + produk + varian aktif), CORE_CATALOG-001. */
  posMenu,
  /** Salinan varian untuk order + daftar ID yang tidak bisa dijual (dipakai CORE_POS-002). */
  variantsForSale,
  /**
   * Satu-satunya jalur naik `catalog_version` (CORE_CATALOG-003): sekali per transaksi, semua outlet tenant +1,
   * `price_snapshot` versi lama, `CatalogChanged@1` per outlet. Dipanggil penulis katalog sebelum tulisan pertama.
   */
  bumpVersionOnce,
  /** Grup modifier aktif per varian (tautan produk `active`, urut tampil), CORE_CATALOG-003. */
  modifierGroupsFor,
  /**
   * Harga efektif outlet pada satu versi katalog (CORE_CATALOG-002): versi berjalan dari katalog kini, versi lama dari
   * `price_snapshot`, versi tak dikenal → `null`.
   */
  pricesAt,
} as const;
