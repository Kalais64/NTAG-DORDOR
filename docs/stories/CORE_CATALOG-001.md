# CORE_CATALOG-001 — Facade `CoreCatalog` + `GET /pos/catalog` (menu POS + setelan pajak outlet)
**Modul:** CORE_CATALOG (facade + query) · endpoint di lapisan `api/` core-pos · **BP:** BP-02.S2, S7; BP-04.S1; BR-02-1/2/4/5
· **Estimasi:** ≤1 hari agen · **Status:** Approved
**Dependensi:** PLATFORM-002, CORE_IAM-001 · **Dibutuhkan oleh:** CORE_SHIFT-001 (`RupiahCodec`), CORE_POS-002 (`variantsForSale`, codec), CORE_POS-003 (kontrak, mulai dengan MSW)
**Konteks (≤5):** `CLAUDE.md`, `BP-02`, `ERD.md` §4, `E1-seed.md`, `ARCHITECTURE.md` §2.

**User story:** Sebagai kasir, saya ingin tablet menampilkan menu brand saya beserta setelan pajak outlet ini, agar keranjang dan
pratinjau total sesuai dengan yang akan dihitung server, tanpa pernah melihat menu kafe lain.

## Aturan
- Menu dan harga milik tenant (BR-02-1); E1 memakai `base_price` (harga per outlet di luar scope). Hanya kategori/produk/varian
  `active` yang dikirim; urut `sort_order`, lalu nama.
- Endpoint ditulis sebagai controller di `core-pos/api/` yang menggabungkan `CoreCatalog.posMenu` + `outlet_tax_settings` milik core-pos.
  Alasan: core-pos sudah bergantung pada core-catalog (`variantsForSale`), dan aturan `no-circular` di dependency-cruiser melarang
  core-catalog memanggil balik core-pos.
- `variantsForSale(tx, variantIds)` mengembalikan salinan untuk order (`productId, productName, variantName, price, taxable`) dan daftar
  ID yang tidak ditemukan/diarsipkan; ID tenant lain tidak terlihat (RLS) sehingga ikut "tidak ditemukan".

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** Sari login di A·SNP·K1 **When** `GET /pos/catalog` **Then** 200 berisi kategori Kopi › Aren Palm Latte dengan varian Medium 32.000 (`isDefault`) dan Large 38.000, `taxable=true`, dan `taxSettings` A·SNP (exclude, `taxBp` 1000, `scBp` 500, `after_discount`, kena PB1, `down`/500, `version`) | `pos-catalog.content` |
| AC2 | **Given** perangkat B·SNP **When** `GET /pos/catalog` **Then** hanya kategori/produk/varian tenant B (Iced Americano 28.000/33.000) dan `taxSettings` B·SNP (include, 10%, SC 0); tidak ada ID atau setelan A; perangkat A·KMG menerima `taxSettings` default KMG, bukan SNP | `pos-catalog.tenant-isolation` |
| AC3 | **Given** varian Large A diarsipkan **When** `GET /pos/catalog` **Then** Large tidak muncul; **When** `CoreCatalog.variantsForSale(tx A, [Medium A, Large A, Medium B])` **Then** Medium A dikembalikan, `missing = [Large A, Medium B]` | `catalog-facade.variants-for-sale` |
| AC4 | **Given** tanpa access token, atau token perangkat saja (tanpa login PIN) **When** `GET /pos/catalog` **Then** 401 `UNAUTHENTICATED` (kode umum CORE_IAM-001) | `pos-catalog.auth` |
| AC5 | **Given** `RupiahCodec` **When** decode `32000` → `32000n`, encode `80500n` → `80500` **Then** berhasil; decode `1.5`, `-1`, `"32000"`, `RUPIAH_MAX + 1` → galat Zod; encode `RUPIAH_MAX + 1n` → galat; decode JSON `-350` lewat `SignedRupiahCodec` → `-350n`, decode `-(RUPIAH_MAX + 1)` → galat; `RUPIAH_MAX < Number.MAX_SAFE_INTEGER` | `rupiah-codec` |

## Sketsa kontrak (`packages/contracts/src/catalog/`)
| Bagian | Bentuk (Zod) |
|---|---|
| `GET /pos/catalog` · Bearer PIN, outlet dari token | `{ categories: [{ id, name, sortOrder }], products: [{ id, categoryId, name, taxable, variants: [{ id, name, price, isDefault }] }], taxSettings: OutletTaxSettings & { version } }` |
| `RupiahCodec` / `SignedRupiahCodec` (**ditambahkan** ke `packages/contracts/src/common/rupiah.ts` yang sudah ada dari CORE_POS-001; `RUPIAH_MAX = 999_999_999_999n`, `RupiahSchema`, `SignedRupiahSchema` tidak diubah. Akhiran `Codec` = JSON ↔ bigint; akhiran `Schema` = skema domain bigint) | `RupiahCodec = z.codec(JSON: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) ↔ domain: RupiahSchema)`; decode menolak nilai > `RUPIAH_MAX`; encode menolak bigint > `RUPIAH_MAX`; test memastikan `RUPIAH_MAX < Number.MAX_SAFE_INTEGER`. `SignedRupiahCodec` (mis. pembulatan ≤0) = JSON integer ↔ `SignedRupiahSchema` (rentang ±`RUPIAH_MAX`). **Dipakai semua story** untuk setiap uang di JSON (CORE_SHIFT-001 `openingFloat`, CORE_POS-002, CORE_POS-003) |
| Facade `core-catalog/index.ts` | `CoreCatalog.posMenu(tx) → { categories, products }` · `CoreCatalog.variantsForSale(tx, ids) → { found: [{ variantId, productId, productName, variantName, price, taxable }], missing: uuid[] }` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| catalog.category, product, variant | baca (`status = active`) | tenant |
| pos.outlet_tax_settings | baca (outlet dari token) | outlet |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±280 baris non-test) | Kontrak + tambahan `RupiahCodec`/`SignedRupiahCodec` di file yang ada (±60), facade + query core-catalog (±120), **pembuatan** `core-pos.module.ts` dan repository `outlet_tax_settings` (±40), controller `GET /pos/catalog` di core-pos (±60), test AC1–5 | `packages/contracts/src/catalog/`, `packages/contracts/src/common/rupiah.ts`, `apps/api/src/modules/core-catalog/` (`index.ts`, `application/`), `apps/api/src/modules/core-pos/core-pos.module.ts`, `core-pos/infra/tax-settings.repository.ts`, `core-pos/api/catalog.controller.ts` |
| FE | — (dipakai CORE_POS-003) | — |
| DevOps | — | — |

`core-pos.module.ts` dan `tax-settings.repository.ts` **dibuat** di story ini; CORE_POS-002 hanya memakainya (menambah provider ke modul, tanpa mengubah repository).

**Di luar scope:** backoffice kelola katalog, modifier, harga & ketersediaan per outlet, versi/snapshot offline, event `CatalogChanged`.
