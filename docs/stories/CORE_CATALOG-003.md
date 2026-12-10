# CORE_CATALOG-003 — Modifier katalog: grup, opsi (+default, kuantitas per opsi), tautan produk, BR-02-3 + jalur versi katalog & `price_snapshot`
**Modul:** CORE_CATALOG · **BP:** BP-02.S3, S7; BR-02-1, BR-02-3, BR-02-4, BR-02-5, BR-02-11 · **Backlog:** F1-CAT-1 (F3, P1) · **Estimasi:** ≤1 hari agen
· **Status:** Ready (supervisor APPROVED 10 Des)
**Dependensi:** CORE_CATALOG-001, PLATFORM-006 (`outbox.add`), PLATFORM-009 (registry event), PLATFORM-011 (audit) · **Dibutuhkan oleh:** CORE_CATALOG-004, CORE_CATALOG-002 (`bumpVersionOnce`, `modifier.csv`), F1-OFF (`pricesAt`)
**Konteks (≤5):** `CLAUDE.md`, `BP-02` (BR-02-3, BR-02-11), `ERD.md` §3–5, ADR-003 #2/#6, `CORE_CATALOG-002.md`.
**Draf awal:** Sahabat (teman pemilik), commit 0fff5d6 (`W1.4-modifier-katalog.md` + prototipe `menu-data.js`); diresmikan BA.

**User story:** Sebagai pengelola katalog, saya ingin menautkan grup pilihan (susu, topping, extra shot) ke produk, menentukan jumlah pilihan,
menandai opsi bawaan, dan mengizinkan add-on berulang (2× extra shot), agar setiap minuman di POS selalu bisa dipesan dengan pilihan yang sah.

## Aturan
- **Jalur versi tunggal `CoreCatalog.bumpVersionOnce(tx, reason)`** (BR-02-11, ADR-003 #2), dipanggil penulis katalog **sebelum tulisan pertama**:
  (1) penanda transaksi `WeakSet<tx>` di modul (bukan GUC: pagar `tenant-context-sources.test.ts` hanya mengizinkan `set_config` `app.*` di `with-tenant.ts`; penanda hilang bersama `tx` saat rollback) → no-op (sekali per transaksi; `reason` = panggilan pertama; savepoint bersarang `tx.transaction()` adalah objek tx lain → penanda dipasang ke tx akar bila kelak dipakai);
  (2) daftar outlet dari facade baru `CoreIam.outletIdsOfTenant(tx)` (tepi CATALOG→IAM ada di `EDGES`), **semua status** termasuk `setup`,
  `temporarily_closed`, `closed`: katalog milik tenant, sehingga outlet yang aktif kembali langsung konsisten tanpa jalur khusus (biaya 1 baris/outlet); outlet baru yang commit setelah daftar dibaca
  tetap versi 1 dan aman karena outlet `setup` belum mengunduh snapshot (versinya naik pada perubahan katalog berikutnya);
  (3) upsert lazy `catalog_version` (`version` 1, `ON CONFLICT DO NOTHING`; tanpa baris = versi 1) lalu `UPDATE … SET version = version + 1
  RETURNING` (kunci baris); (4) per outlet satu `price_snapshot` versi lama: varian `{price = base_price, taxable, productId, name, status}` +
  opsi `{priceDelta, name, status}` (Fase 1 tanpa `outlet_price`); (5) satu `CatalogChanged@1 {outletId, reason}` per outlet (`outlet_id` terisi);
  (6) tandai `tx` di `WeakSet`.
- **Serialisasi:** setiap penulis katalog (use case ini, impor CSV) mengambil `pg_advisory_xact_lock` kunci `catalog.write:<tenant>` (re-entrant)
  lalu membaca ulang, sehingga kunci baris versi dan baris grup tidak saling menunggu (tanpa deadlock), dan dua penulisan paralel yang bersama-sama
  melampaui batas tidak keduanya berhasil.
- `ModifierWriter.apply(tx, changes)` dipakai impor `modifier.csv`/`menu.csv` (CORE_CATALOG-002) dan UI katalog nanti (BR-02-13). Fase 1 tanpa
  endpoint CRUD. Urutan: kunci → baca → validasi keadaan akhir → bila ada perubahan nyata: `bumpVersionOnce(tx, 'modifier_change')` → tulis → audit.
- **Kode (kunci upsert):** `code` kosong → baris baru, kode dibuat server `G…` (grup, unik per tenant) / `O…` (opsi, unik per grup) + 6 karakter base32, format sama dengan `sku` CORE_CATALOG-002, dibuat ulang bila bentrok; `code` terisi & tak dikenal di tenant (termasuk kode milik tenant lain) → `NOT_FOUND` (CSV: `CODE_NOT_FOUND`); kode grup, kode opsi dalam satu grup, atau `productId` ganda dalam satu operasi → `DUPLICATE_CODE`; galat apa pun → tanpa tulisan.
- **Validasi keadaan akhir** (semua perubahan satu operasi digabung): `0 ≤ min_select ≤ max_select`, `max_select ≥ 1`;
  `1 ≤ max_qty_per_option ≤ min(10, max_select)`; opsi default `active` per grup ≤ `max_select`; opsi `archived` bukan default.
  Grup input wajib ≥1 opsi (`options.min(1)` di skema; grup tanpa opsi tidak bisa dibuat).
- **(a) Grup dapat dipenuhi:** grup `active` wajib `opsi active × max_qty_per_option ≥ min_select`, selain itu `MIN_SELECT_UNSATISFIABLE`
  (juga saat mengarsipkan opsi); opsi pengganti atau min baru dalam operasi yang sama diperhitungkan. Grup `archived` bila semua opsinya `archived`,
  kembali `active` bila ada opsi aktif. Mengarsipkan opsi mengosongkan `is_default` di transaksi yang sama.
- **Tautan produk–grup** punya `status active|archived`: `links` mengganti daftar grup produk; grup yang dilepas → `archived`, upsert pada
  UNIQUE(product, group) mengaktifkan lagi tautan lama. `modifierGroupsFor` dan pembaca POS (CORE_CATALOG-004) hanya memakai tautan `active`.
- **(b) Add-on berulang:** `max_qty_per_option` per grup (setelan, default 1). Kuantitas opsi dihitung terhadap min/max grup. Tautan berlaku untuk semua varian produk.
- **Audit** before/after (BR-02-4): `catalog.modifier_group.update` (min/maks/kuantitas/nama), `catalog.modifier_option.update` (nama/harga),
  `catalog.modifier_option.archive`, `catalog.product_modifier_group.update` (daftar grup produk + urutan). Tanpa perubahan → tanpa versi/event/audit.
- Opsi/grup/snapshot tidak pernah dihapus (BR-02-5): `app` tanpa DELETE pada tabel modifier; `price_snapshot` `app` hanya SELECT/INSERT.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** seed A **When** Rina membuat grup Susu (min 1, maks 1) dengan Fresh Milk Rp0 default + Oat Milk +Rp8.000, ditautkan ke Aren Palm Latte **Then** tersimpan, `CoreCatalog.modifierGroupsFor(tx, [Medium, Large])` mengembalikan grup yang sama untuk kedua varian, `catalog_version` SNP & KMG +1, 2 `CatalogChanged@1 {outletId, reason: 'modifier_change'}`, audit grup + opsi + `product_modifier_group.update` | `catalog-modifier.create` |
| AC2 | **Given** grup Susu **When** disimpan dengan min −1, maks 0, min > maks, `max_qty_per_option` 0 / 11 / > maks, atau 2 default aktif pada maks 1 **Then** ditolak dengan kode per galat (`MIN_SELECT_INVALID`, `MAX_SELECT_INVALID`, `MIN_GT_MAX`, `MAX_QTY_INVALID`, `DEFAULT_EXCEEDS_MAX`), data & versi tetap; grup tanpa opsi → ditolak skema; **When** dua transaksi paralel masing-masing menandai 1 default baru pada grup maks 1 **Then** tepat satu berhasil | `catalog-modifier.validation`, `catalog-modifier.concurrency` |
| AC3 | **Given** grup Susu aktif (min 1) dengan 2 opsi aktif **When** kedua opsi diarsipkan sementara grup tetap ditautkan **Then** grup menjadi `archived`; **When** grup Extra Shot min 2, `max_qty_per_option` 1, satu opsi aktif **Then** `MIN_SELECT_UNSATISFIABLE`; dengan `max_qty_per_option` 2, atau opsi kedua ditambahkan dalam operasi yang sama **Then** diterima | `catalog-modifier.satisfiable` |
| AC4 | **Versi & snapshot.** **Given** Oat Milk +Rp8.000, SNP versi v, KMG `temporarily_closed`, outlet ketiga tanpa baris versi **When** satu transaksi memanggil `bumpVersionOnce` 2× **Then** tiap outlet naik tepat +1 (outlet tanpa baris → 2), satu `price_snapshot` per outlet versi lama memuat Large Rp38.000 + Oat `priceDelta` 8.000, satu `CatalogChanged@1` per outlet (proyeksi SSE `{outletId}`); `app` UPDATE/DELETE `price_snapshot` → ditolak (PR 1/2). **When** Oat default diarsipkan lewat `apply` (Fresh tetap aktif) **Then** baris Oat tetap ada (`archived`, `is_default` false), versi +1, snapshot versi itu memuat Oat 8.000 `active`; `app` DELETE `modifier_option` → ditolak; opsi `archived` + `is_default` dalam satu operasi → `ARCHIVED_DEFAULT`; **When** grup Susu dilepas dari Aren Palm Latte **Then** tautan `archived` (baris tetap), versi +1, audit `catalog.product_modifier_group.update`, `modifierGroupsFor` tanpa Susu; ditautkan lagi → tautan lama `active` (PR 2/2). Salinan nama/harga opsi di order lama diuji di AC F1-POS-1 | `catalog-version.bump`, `catalog-modifier.archive` |
| AC5 | **Isolasi.** **Given** grup tenant B **When** use case konteks A menautkan grup B ke produk A, atau mengubah opsi B **Then** `NOT_FOUND`, data B tetap; `modifierGroupsFor` A tidak memuat grup B; `bumpVersionOnce` A tidak mengubah `catalog_version`/`price_snapshot` B dan `outletIdsOfTenant` A tanpa outlet B; tanpa `withTenant` → ditolak RLS (4 tabel baru) | `catalog-modifier.tenant-isolation` |

## Sketsa kontrak & facade
| Bagian | Bentuk |
|---|---|
| `packages/contracts/src/catalog/events.ts` + registry | `CATALOG_CHANGED = {type: 'CatalogChanged', version: 1}` · `CatalogChangedV1Schema = z.object({ outletId: z.uuid(), reason: z.enum(['modifier_change']) })` (CORE_CATALOG-002 menambah `'csv_import'`) · `define(CATALOG_CHANGED, { emitter: 'core-catalog', sse: sseRef(CatalogChangedV1Schema, 'outletId') })`, `listeners: []` (BP-02.S7: POS menarik snapshot) |
| `packages/contracts/src/catalog/modifier.ts` | `ModifierGroupInputSchema { code?, name 1–80, minSelect int ≥0, maxSelect int ≥1, maxQtyPerOption int 1–10 (1), sortOrder int, options: ModifierOptionInput[].min(1) }` · `ModifierOptionInputSchema { code?, name 1–80, priceDelta: RupiahCodec, isDefault bool, sortOrder int, status: 'active' \| 'archived' }` · `MODIFIER_RULE_CODES` (5 kode AC2 + `MIN_SELECT_UNSATISFIABLE`, `ARCHIVED_DEFAULT`) · `checkGroupRules(group) → { code, optionCode? }[]` (murni; dipakai use case & pratinjau CSV) |
| Use case `core-catalog/application/modifier-writer.ts` | `apply(tx, { groups, links: [{ productId, groupCodes[] }] }) → { changed: boolean, errors }`; galat → tanpa tulisan |
| Facade `CoreCatalog` | `bumpVersionOnce(tx, reason) → void` · `modifierGroupsFor(tx, variantIds) → Map<variantId, Group[]>` (tautan, grup & opsi `active`, urut `sort_order`) |
| Facade `CoreIam` | `outletIdsOfTenant(tx) → string[]` (semua outlet tenant RLS, urut id) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| catalog.modifier_group (+ `max_qty_per_option`), modifier_option, product_modifier_group (+ `status`) — migrasi baru, RLS + FORCE, `app` SELECT/INSERT/UPDATE (tanpa DELETE) | tulis / baca | tenant (`tenant_id`) |
| catalog.price_snapshot — migrasi baru, RLS + FORCE, `app` SELECT/INSERT saja, UNIQUE(`tenant_id`, `outlet_id`, `catalog_version`) | tulis (append) | outlet (`outlet_id`) |
| catalog.catalog_version (tabel ada: dibuat migrasi 0002, RLS/GRANT 0003) | upsert + naik | outlet |
| catalog.product, variant · iam.outlet (lewat `CoreIam.outletIdsOfTenant`) | baca | tenant |
| platform.audit_log, outbox_event | tulis | tenant (+outlet) |

## Pembagian tugas (PR bertumpuk, total ±470 baris non-test > ±400)
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1/2 (±210) | Migrasi 4 tabel (FK komposit `tenant_id`, CHECK min/maks/kuantitas, `status` tautan) + RLS/FORCE/GRANT (±110), `CatalogChanged@1` + registry (±20), `CoreIam.outletIdsOfTenant` (±15), `bumpVersionOnce` (±65), test AC4 bagian 1 + RLS AC5 | `apps/api/drizzle/`, `apps/api/src/modules/core-catalog/`, `apps/api/src/modules/core-iam/` (application + `index.ts`), `packages/contracts/src/catalog/`, `packages/contracts/src/events/registry.ts` |
| BE · PR 2/2 (±260, base PR 1/2) | Kontrak modifier + `checkGroupRules` (±80), `ModifierWriter` + kunci + audit (±130), `modifierGroupsFor` (±50), test AC1–3, AC4 bagian 2, AC5 | `packages/contracts/src/catalog/`, `apps/api/src/modules/core-catalog/` |
| FE · DevOps | — (UI lewat CSV CORE_CATALOG-002; POS di CORE_CATALOG-004) | — |

**Keputusan & sumber.** (a) Square: min boleh melebihi jumlah opsi hanya bila kuantitas diizinkan ([CatalogModifierList](https://developer.squareup.com/reference/square/objects/CatalogModifierList));
Toast: grup wajib memaksa kasir memilih ([ModifierGroup](https://doc.toasttab.com/openapi/menus/tag/Data-definitions/schema/ModifierGroup/)).
(b) Square `allow_quantities` ([help 5119](https://squareup.com/help/us/en/article/5119-create-and-manage-item-modifiers)), Toast duplikat dihitung per pilihan
([Multiple Modifier Selection](https://support.toasttab.com/en/article/Duplicate-Modifiers-in-Online-Ordering)), Bopple batas per opsi + maks grup
([Modifier quantities](https://help.bopple.com/modifier-quantities)); Majoo "Maks. Pilih Ekstra" tanpa kuantitas per ekstra = default 1 ([Produk Ekstra](https://majoo.id/panduan-pengguna/detail/256)).
Snapshot sinkron di transaksi kenaikan versi, bukan dari event: ADR-003 #2 (alasan (1)–(3)).

**Di luar scope:** endpoint/UI CRUD (CSV), harga opsi per outlet, opsi habis per outlet, resep opsi (F2), modifier bersarang, `pricesAt` (CORE_CATALOG-002).
