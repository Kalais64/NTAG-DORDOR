# CORE_CATALOG-004 — Modifier di katalog POS + validasi pilihan (opsi default, kuantitas per opsi, galat per grup)
**Modul:** CORE_CATALOG (facade + kontrak) · endpoint `GET /pos/catalog` di lapisan `api/` core-pos · **BP:** BP-02.S7, BP-04.S1; BR-02-3, BR-02-4
· **Backlog:** F1-CAT-2 (F3, P1) · **Estimasi:** ≤1 hari agen · **Status:** Ready (supervisor APPROVED 10 Des)
**Dependensi:** CORE_CATALOG-003 · **Dibutuhkan oleh:** F1-POS-1 (sheet modifier di keranjang + harga order), mod-table-qr (Q3), snapshot offline F1-OFF
**Konteks (≤5):** `CLAUDE.md`, `BP-02` (BR-02-3), `ERD.md` §4, `CORE_CATALOG-001.md`, `CORE_CATALOG-003.md`.
**Draf awal:** Sahabat (teman pemilik), commit 0fff5d6 (`W1.4-modifier-katalog.md`, `resolveModifiers` di `menu-data.js`); diresmikan BA.

**User story:** Sebagai kasir, saat menambahkan minuman saya ingin opsi bawaan sudah terpilih dan setiap pilihan wajib yang kurang
ditunjukkan per grup sebelum item masuk keranjang, agar pesanan kustom cepat dan harganya sama dengan yang dihitung server.

## Aturan
- `GET /pos/catalog` menambah `modifierGroups` per produk: hanya tautan, grup & opsi `active`, urut `sort_order` tautan lalu opsi; produk tanpa grup → `[]`.
  Skema yang sama dipakai snapshot offline (Dexie), sehingga aturan di bawah juga berjalan offline.
- **Satu fungsi murni di contracts** dipakai FE (sheet POS, QR) dan BE (facade): `initialModifierSelection(groups, saved?)` → item baru = semua
  opsi default aktif (qty 1); edit item = pilihan tersimpan apa adanya (default katalog tidak menimpa). `validateModifierSelection(groups, sel)`
  → daftar isu; kosong = sah.
- **Penghitungan:** per baris item, jumlah = Σ `qty` opsi dalam grup (bukan jumlah minuman); `min_select ≤ jumlah ≤ max_select`, `qty` per opsi
  ≤ `max_qty_per_option`; `optionId` sama dua kali dalam satu baris tidak sah (kuantitas memakai `qty`). Grup wajib yang tidak dikirim = jumlah 0.
- **(c) Bentuk galat:** satu kode 422 `MODIFIER_SELECTION_INVALID` berisi semua isu (≤100) per baris & grup, agar UI menandai grup yang perlu
  diperbaiki. Opsi arsip, opsi produk lain, dan opsi tenant lain → satu alasan `OPTION_UNAVAILABLE` (tidak membedakan, tidak membocorkan data).
- Harga opsi selalu dari katalog server; klien tidak mengirim harga. Server **tidak** menambah opsi default yang tidak dikirim.
  `modifiersTotal` per unit = Σ(`priceDelta` × `qty`); tambahan harga ikut status kena PB1 produknya (pajak per nota, setelan outlet).
- Android (Chrome) dan iPad (Safari) sama: fungsi murni tanpa API perangkat. Tanpa modul opsional terlibat; QR (MOD_TABLE_QR) memakai fungsi yang sama bila aktif.
- **Online saja:** `resolveModifiers` (versi kini) dipakai order online. Sinkron order offline (F1-OFF) **tidak** memakainya: harga & nama opsi
  diambil dari `CoreCatalog.pricesAt(tx, outletId, catalogVersion)` (snapshot versi yang dirujuk klien, `options`), sehingga opsi yang diarsipkan
  setelah order dibuat tetap diterima + flag (ADR-003), bukan `OPTION_UNAVAILABLE`.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** grup Susu (CORE_CATALOG-003 AC1) + Topping (min 0, maks 2) di Aren Palm Latte, opsi arsip "Soy" **When** Sari `GET /pos/catalog` **Then** Latte memuat 2 grup berurutan dengan `minSelect`, `maxSelect`, `maxQtyPerOption`, opsi `{id, name, priceDelta, isDefault}` tanpa Soy; produk tanpa grup → `modifierGroups: []`; perangkat tenant B tidak menerima grup/opsi A | `pos-catalog.modifiers`, `pos-catalog.tenant-isolation` |
| AC2 | **Given** Susu min 1/maks 1 default Fresh Milk **When** `initialModifierSelection` item baru **Then** `[Fresh ×1]`; **When** edit item tersimpan `[Oat ×1]` **Then** tetap Oat; Oat diarsipkan → isu `OPTION_UNAVAILABLE`; Susu tanpa default → `[]` + isu `BELOW_MIN`; grup min 2/maks 3 dengan 1 default → isu `BELOW_MIN` sampai 1 opsi lagi dipilih | `modifier-selection.initial` (contracts) |
| AC3 | **Given** Topping min 0/maks 2 **When** validasi 0, 2, 3 opsi berbeda, dan satu `optionId` dua kali **Then** 0 & 2 sah; 3 → `ABOVE_MAX {selected 3, max 2}`; duplikat → `DUPLICATE_OPTION`, tidak dihitung sebagai pilihan kedua | `modifier-selection.limits` |
| AC4 | **Given** grup Extra Shot (min 0, maks 3, `maxQtyPerOption` 2, Espresso +Rp6.000) **When** `[Espresso ×2]` **Then** sah, `CoreCatalog.resolveModifiers` → `modifiersTotal` 12.000; `[Espresso ×3]` → `OPTION_QTY_ABOVE_MAX`; `[Espresso ×2, Caramel ×2]` → `ABOVE_MAX` (4 > 3); grup `maxQtyPerOption` 1 dengan `qty` 2 → `OPTION_QTY_ABOVE_MAX` | `modifier-selection.quantity`, `catalog-facade.resolve-modifiers` |
| AC5 | **Given** konteks tenant A **When** `resolveModifiers` menerima opsi arsip, opsi grup yang tidak ditautkan ke produk varian itu, dan opsi tenant B **Then** tiga isu `OPTION_UNAVAILABLE` dengan `optionId` yang dikirim saja; isu lolos `ModifierIssueSchema` (amplop 422 diuji di F1-POS-1); tidak ada nama/harga B; opsi default berbayar yang tidak dikirim tidak ditambahkan | `catalog-facade.resolve-modifiers.isolation` |

## Sketsa kontrak (`packages/contracts/src/catalog/`)
| Bagian | Bentuk (Zod) |
|---|---|
| `GET /pos/catalog` (perluasan) | `PosProductSchema` += `modifierGroups: PosModifierGroup[]` · `PosModifierGroupSchema { id, name, minSelect int ≥0, maxSelect int ≥1, maxQtyPerOption int 1–10, options: [{ id, name, priceDelta: RupiahCodec, isDefault }].min(1) }` (respons `z.object` strip, klien lama aman) |
| Pilihan (dipakai F1-POS-1 di baris order) | `ModifierSelectionSchema = z.array(z.object({ optionId: z.uuid(), qty: z.int().min(1).max(10) })).max(50)` |
| Isu | `ModifierIssueSchema { line: int ≥0 (indeks baris request), groupId?: uuid, optionId?: uuid, reason: enum(BELOW_MIN, ABOVE_MAX, OPTION_QTY_ABOVE_MAX, DUPLICATE_OPTION, OPTION_UNAVAILABLE), selected?: int, min?: int, max?: int }` |
| Galat (`common/http.ts`) | `ERROR_STATUS.MODIFIER_SELECTION_INVALID = 422` · `err('MODIFIER_SELECTION_INVALID', z.object({ issues: z.array(ModifierIssueSchema).min(1).max(100) }))` |
| Facade `CoreCatalog` | `resolveModifiers(tx, lines: [{ variantId, modifiers: ModifierSelection }]) → { lines: [{ modifiers: [{ optionId, groupId, optionName, groupName, priceDelta, qty }], modifiersTotal }], issues }` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| catalog.modifier_group, modifier_option, product_modifier_group (tautan `active`), variant | baca (`active`, RLS) | tenant |
| pos.order_line_modifier (skema di ERD §4, ditulis F1-POS-1) | — | outlet |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±260 baris non-test) | Kontrak + kode galat (±70), fungsi murni `initial`/`validate` (±80), query grup di `posMenu` (±50), facade `resolveModifiers` (±60), test AC1–5 | `packages/contracts/src/catalog/`, `packages/contracts/src/common/http.ts`, `apps/api/src/modules/core-catalog/`, `core-pos/api/catalog.controller.ts` |
| FE | Folder `apps/staff/src/mocks/` + `handlers.ts` induk dibuat oleh PR yang merge lebih dulu (story ini atau CORE_CATALOG-002 PR 3); PR berikutnya hanya menambah entri (`msw` 3.0.8 sudah di catalog `pnpm-workspace.yaml`) + fixture MSW `modifierGroups` (Latte: Susu + Topping + Extra Shot) untuk sheet F1-POS-1; tanpa UI di story ini | `apps/staff/src/mocks/` |
| DevOps | — | — |

**Keputusan & sumber (c).** Satu kode + daftar isu per lokasi seperti RFC 9457 §3 (`errors[]` dengan penunjuk per galat validasi,
[RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html)); validasi per daftar modifier di Square ([Modifier validation](https://square.github.io/custom-sites-docs/site-theme-sdk/item-helpers/modifier-validation));
mengikuti pola `VALIDATION.details.issues` yang ada di `ApiErrorSchema`.

**Di luar scope:** sheet UI POS & keranjang, penyimpanan `order_line_modifier` dan harga order (F1-POS-1), QR (Q3), opsi habis per outlet.
