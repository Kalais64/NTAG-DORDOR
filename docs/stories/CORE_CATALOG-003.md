# CORE_CATALOG-003 — Modifier katalog: grup, opsi (+default, kuantitas per opsi), tautan ke produk, aturan BR-02-3
**Modul:** CORE_CATALOG · **BP:** BP-02.S3, S7; BR-02-1, BR-02-3, BR-02-4, BR-02-5, BR-02-11 · **Backlog:** F1-CAT-1 (F3, P1) · **Estimasi:** ≤1 hari agen
· **Status:** Ready (menunggu review supervisor)
**Dependensi:** CORE_CATALOG-001, PLATFORM-006 (`outbox.add`), PLATFORM-011 (audit) · **Dibutuhkan oleh:** CORE_CATALOG-004, CORE_CATALOG-002 PR 2 (`modifier.csv`)
**Konteks (≤5):** `CLAUDE.md`, `BP-02` (BR-02-3), `ERD.md` §4–5, `CORE_CATALOG-001.md`, `CORE_CATALOG-002.md`.
**Draf awal:** Sahabat (teman pemilik), commit 0fff5d6 (`W1.4-modifier-katalog.md` + prototipe `menu-data.js`); diresmikan BA.

**User story:** Sebagai pengelola katalog, saya ingin menautkan grup pilihan (susu, topping, extra shot) ke produk, menentukan jumlah pilihan,
menandai opsi bawaan, dan mengizinkan add-on berulang (2× extra shot), agar setiap minuman di POS selalu bisa dipesan dengan pilihan yang sah.

## Aturan
- Satu use case tulis `ModifierWriter.apply(tx, changes)` dipakai impor `modifier.csv`/`menu.csv` (CORE_CATALOG-002) dan UI katalog nanti
  (BR-02-13). Fase 1 tanpa endpoint CRUD; story ini = tabel + use case + facade baca.
- **Validasi pada keadaan akhir** (semua perubahan satu operasi digabung, lalu dicek): `0 ≤ min_select ≤ max_select`, `max_select ≥ 1`;
  `1 ≤ max_qty_per_option ≤ min(10, max_select)`; opsi default `active` per grup ≤ `max_select`; opsi `archived` bukan default.
- **(a) Grup harus dapat dipenuhi:** setiap grup `active` wajib `jumlah opsi active × max_qty_per_option ≥ min_select`, selain itu ditolak
  `MIN_SELECT_UNSATISFIABLE` (juga saat mengarsipkan opsi). Opsi pengganti atau min baru dalam operasi yang sama diperhitungkan.
- **Status grup** mengikuti opsinya: `archived` bila semua opsinya `archived`, kembali `active` bila ada opsi aktif (seperti produk–varian).
- **(b) Add-on berulang:** `max_qty_per_option` per grup (setelan, default 1 = tiap opsi paling banyak 1×). Kuantitas opsi ikut dihitung
  terhadap min/max grup. Tautan grup berlaku untuk semua varian produk.
- **Atomik:** use case mengunci baris grup terdampak `FOR UPDATE` (terurut `id`) lalu membaca ulang, sehingga dua penulisan paralel yang
  bersama-sama melampaui batas tidak keduanya berhasil. Mengarsipkan opsi mengosongkan `is_default` di transaksi yang sama.
- Perubahan nyata → `catalog_version` naik **sekali per transaksi** untuk semua outlet tenant (BR-02-11, menyalin `price_snapshot` dulu) +
  satu `CatalogChanged@1 {outletId, reason: 'modifier_change'}` per outlet. Audit `catalog.modifier_group.update` (min/maks/kuantitas/nama)
  dan `catalog.modifier_option.update` (nama/harga), before/after (BR-02-4). Tanpa perubahan → tanpa versi/event/audit.
- Opsi/grup tidak pernah dihapus (BR-02-5); order lama menyimpan salinan nama & harga, tidak berubah.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** seed A **When** Rina membuat grup Susu (min 1, maks 1) dengan Fresh Milk Rp0 default + Oat Milk +Rp8.000, ditautkan ke Aren Palm Latte **Then** tersimpan, `CoreCatalog.modifierGroupsFor(tx, [Medium, Large])` mengembalikan grup yang sama untuk kedua varian, `catalog_version` SNP & KMG +1, 2 `CatalogChanged@1`, audit grup + opsi | `catalog-modifier.create` |
| AC2 | **Given** grup Susu **When** disimpan dengan min −1, maks 0, min > maks, `max_qty_per_option` 0 / 11 / > maks, atau 2 default aktif pada maks 1 **Then** ditolak dengan kode per galat (`MIN_SELECT_INVALID`, `MAX_SELECT_INVALID`, `MIN_GT_MAX`, `MAX_QTY_INVALID`, `DEFAULT_EXCEEDS_MAX`), data & versi tetap; **When** dua transaksi paralel masing-masing menandai 1 default baru pada grup maks 1 **Then** tepat satu berhasil | `catalog-modifier.validation`, `catalog-modifier.concurrency` |
| AC3 | **Given** grup Susu aktif (min 1) dengan 2 opsi aktif **When** kedua opsi diarsipkan sementara grup tetap ditautkan **Then** grup menjadi `archived`; **When** grup Extra Shot min 2, `max_qty_per_option` 1, satu opsi aktif **Then** `MIN_SELECT_UNSATISFIABLE`; dengan `max_qty_per_option` 2, atau opsi kedua ditambahkan dalam operasi yang sama **Then** diterima | `catalog-modifier.satisfiable` |
| AC4 | **Given** Oat Milk default dan sudah terjual di order SNP **When** diarsipkan (Fresh Milk tetap aktif) **Then** `is_default` dikosongkan, versi +1, order lama tetap "Oat Milk +Rp8.000"; **When** satu operasi mengirim opsi `archived` + `is_default` **Then** `ARCHIVED_DEFAULT`; tidak ada jalur DELETE | `catalog-modifier.archive` |
| AC5 | **Isolasi.** **Given** grup tenant B **When** use case dalam konteks A menautkan grup B ke produk A, atau mengubah opsi B **Then** `NOT_FOUND`, data B tetap; `modifierGroupsFor` konteks A tidak memuat grup B; tanpa `withTenant` → ditolak RLS | `catalog-modifier.tenant-isolation` |

## Sketsa kontrak & facade
| Bagian | Bentuk |
|---|---|
| `packages/contracts/src/catalog/modifier.ts` | `ModifierGroupInputSchema { code?, name 1–80, minSelect int ≥0, maxSelect int ≥1, maxQtyPerOption int 1–10 (1), sortOrder int, options: ModifierOptionInput[] }` · `ModifierOptionInputSchema { code?, name 1–80, priceDelta: RupiahCodec, isDefault bool, sortOrder int, status: 'active' \| 'archived' }` · `MODIFIER_RULE_CODES` (5 kode AC2 + `MIN_SELECT_UNSATISFIABLE`, `ARCHIVED_DEFAULT`) · fungsi murni `checkGroupRules(group) → { code, optionCode? }[]` (dipakai use case & pratinjau CSV) |
| Use case `core-catalog/application/modifier-writer.ts` | `apply(tx, { groups, links: [{ productId, groupCodes[] }] }) → { changed: boolean, errors }`; galat → tanpa tulisan |
| Facade `CoreCatalog` | `modifierGroupsFor(tx, variantIds) → Map<variantId, Group[]>` (grup & opsi `active`, urut `sort_order`) · `bumpVersionOnce(tx, reason)` (sekali per transaksi; dipakai juga CSV) |
| Event | `CatalogChangedV1Schema.reason` += `'modifier_change'` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| catalog.modifier_group (+ `max_qty_per_option`), modifier_option, product_modifier_group — migrasi baru, RLS + FORCE, `app` tanpa DELETE | tulis / baca | tenant (`tenant_id`) |
| catalog.product, variant | baca | tenant |
| catalog.catalog_version, price_snapshot | tulis (+1 per outlet tenant) | outlet (`outlet_id`) |
| platform.audit_log, outbox_event | tulis | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±320 baris non-test) | Migrasi 3 tabel (FK komposit `tenant_id`, CHECK min/maks/kuantitas) (±60), kontrak + `checkGroupRules` (±80), use case + kunci + versi/event/audit (±130), facade baca (±50), test AC1–5 | `apps/api/drizzle/`, `apps/api/src/modules/core-catalog/`, `packages/contracts/src/catalog/`, `packages/contracts/src/events/` |
| FE · DevOps | — (UI lewat CSV CORE_CATALOG-002; POS di CORE_CATALOG-004) | — |

**Keputusan & sumber.** (a) Square: min boleh melebihi jumlah opsi hanya bila kuantitas diizinkan ([CatalogModifierList](https://developer.squareup.com/reference/square/objects/CatalogModifierList));
Toast: grup wajib memaksa kasir memilih, grup harus konsisten ([ModifierGroup](https://doc.toasttab.com/openapi/menus/tag/Data-definitions/schema/ModifierGroup/)).
(b) Square `allow_quantities` ([help 5119](https://squareup.com/help/us/en/article/5119-create-and-manage-item-modifiers)), Toast duplikat dihitung harga per pilihan
([Multiple Modifier Selection](https://support.toasttab.com/en/article/Duplicate-Modifiers-in-Online-Ordering)), Bopple batas per opsi + maks grup tetap berlaku
([Modifier quantities](https://help.bopple.com/modifier-quantities)); Toast memaksa tanpa duplikat bila maks 1 → `max_qty_per_option ≤ max_select`.

**Di luar scope:** endpoint/UI CRUD (CSV), harga opsi per outlet, opsi habis per outlet, resep opsi (F2), modifier bersarang.
