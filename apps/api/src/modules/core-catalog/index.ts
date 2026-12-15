// Facade publik core-catalog. Modul lain (core-pos), seed, dan akar komposisi hanya mengimpor dari sini.
import { bumpVersionOnce, currentVersion, pricesAt } from './application/catalog-version.js';
import { modifierGroupsFor } from './application/modifier-groups-for.js';
import { posMenu } from './application/pos-menu.js';
import { resolveModifiers } from './application/resolve-modifiers.js';
import { variantsForSale } from './application/variants-for-sale.js';

export { CoreCatalogModule } from './core-catalog.module.js';
export { CORE_CATALOG_DEFAULT_PERMISSIONS } from './domain/default-permissions.js';
export type { PriceSnapshotPrices } from './domain/price-snapshot.js';
export type {
  ModifierGroupForSale,
  ModifierOptionForSale,
} from './application/modifier-groups-for.js';
export type { PosMenu } from './application/pos-menu.js';
export type {
  ResolvedModifier,
  ResolvedModifiers,
  ResolveModifiersLine,
} from './application/resolve-modifiers.js';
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
  /** `catalog_version` outlet kini (default 1), CORE_POS-007: `GET /pos/catalog` & 409 `PRICE_CHANGED`. */
  currentVersion,
  /** Harga efektif outlet pada versi katalog tertentu (live / `price_snapshot` / `null`), CORE_CATALOG-002. */
  pricesAt,
  /** Grup modifier aktif per varian (tautan produk `active`, urut tampil), CORE_CATALOG-003. */
  modifierGroupsFor,
  /**
   * Validasi + harga modifier baris order ONLINE dari katalog kini (CORE_CATALOG-004); isu → 422
   * `MODIFIER_SELECTION_INVALID` di pemanggil. Sinkron offline memakai `pricesAt`.
   * PRASYARAT: pemanggil WAJIB memvalidasi varian lebih dulu (`variantsForSale`, 422 `VARIANT_NOT_FOUND`) di `tx`
   * yang sama; fungsi ini hanya memuat grup untuk `variantId` yang ditemukan dan tidak menolak varian arsip/asing.
   */
  resolveModifiers,
} as const;
