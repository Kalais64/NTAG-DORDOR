# CORE_CATALOG-002 — Katalog lewat CSV: ekspor → edit → impor (`modifier.csv` lalu `menu.csv`, upsert per kunci, tanpa hapus)
**Modul:** CORE_CATALOG · **BP:** BP-02.S1–S3, S7; BR-02-1..5, BR-02-11, BR-02-13, BR-01-8 · **Backlog:** G1-7 (U1, F3) · **Estimasi:** ≤1 hari agen
· **Status:** Ready (menunggu CORE_CATALOG-003 #62)
**Dependensi:** CORE_CATALOG-003 (F1-CAT-1: tabel modifier + use case `ModifierWriter` + `checkGroupRules`, BR-02-3), CORE_IAM-005 (sesi backoffice), PLATFORM-006 (`outbox.add`), PLATFORM-011 (audit),
CORE_IAM-002 (registry izin), CORE_IAM-010 (`@PermissionScope({scope:'tenant'})`) · **Dibutuhkan oleh:** onboarding pilot (menu kafe dimuat sebelum go-live)
**Konteks (≤5):** `CLAUDE.md`, `BP-02` (BR-02-13), `ERD.md` §3–5, `CORE_CATALOG-001.md`, `E1-seed.md`.

**User story:** Sebagai Owner, saya mengunduh menu sebagai CSV, mengeditnya di Excel/Google Sheets (harga baru, item baru, arsipkan item),
lalu mengunggahnya kembali; saya melihat ringkasan perubahan dan semua galat per baris sebelum diterapkan, dan tidak ada item yang terhapus.

## Aturan
- **Izin** `catalog.manage` (bawaan Owner & Manager, didaftarkan core-catalog di registry izin CORE_IAM-002: entri baru
  `CORE_CATALOG_DEFAULT_PERMISSIONS` di `MODULE_DEFAULT_PERMISSIONS`), semua route ber-`@PermissionScope({scope:'tenant'})` (CORE_IAM-010):
  hanya penugasan "semua outlet" (katalog milik tenant, BR-02-1). Impor diserialkan `pg_advisory_xact_lock` kunci `catalog.write:<tenant>` (kunci penulis katalog yang sama dengan CORE_CATALOG-003).
- **Format (aturan sistem):** UTF-8 (+BOM saat ekspor), CRLF, RFC 4180; pemisah ekspor `,` atau `;` (`?delimiter=`; `;` untuk Excel berlokal
  Indonesia), impor mendeteksi `,`/`;` dari baris header. Header = kolom BR-02-13 (tanpa beda huruf besar/kecil, urutan bebas); kolom kurang/tak
  dikenal → 400 `CSV_HEADER_INVALID`. ≤1 MB dan ≤2.000 baris data → selebihnya 413 `CSV_TOO_LARGE`. **Injeksi formula** (OWASP): sel ekspor yang
  diawali `=`, `+`, `-`, `@`, tab, CR diberi awalan `'`; impor membuang awalan `'` itu.
- **Nilai:** harga Rupiah utuh ≥0; menerima `32000`, `32.000`, `32,000`, `Rp 32.000` (pemisah ribuan kelompok 3 digit); desimal/lainnya →
  `PRICE_INVALID`. Boolean `ya/tidak/yes/no/true/false/1/0`; status `active/archived` (`aktif/arsip`). Teks di-trim; nama produk/varian/opsi 1–80,
  kategori 1–40. `sku`/kode buatan sistem diawali huruf (`V…`, `G…`, `O…`, 6 karakter base32) agar tidak diubah spreadsheet menjadi angka.
- **Semantik `menu.csv`** (satu baris per varian): `sku` terisi & dikenal → ubah varian; terisi & tak dikenal → `SKU_NOT_FOUND`; kosong → varian
  baru. Produk = produk dari `sku`, atau (kategori, nama produk) tanpa beda huruf untuk baris baru; kolom produk (`category`, `product`, `taxable`,
  `requires_preparation`, `modifier_groups`) wajib sama di semua barisnya → `PRODUCT_FIELDS_MISMATCH`. Kategori baru dibuat dari namanya, tidak
  pernah dihapus. Tepat satu `is_default_variant` per produk di antara varian aktif (kosong → varian aktif pertama menurut `sort_order`; >1 →
  `DEFAULT_VARIANT_MULTIPLE`). Produk `archived` bila semua variannya `archived`. `modifier_groups` (kode dipisah `|`) harus grup aktif yang ada
  → `GROUP_CODE_UNKNOWN`; tautan produk diganti sesuai daftar (urutan = urutan tampil; grup yang dilepas → tautan `archived`, bukan dihapus). Varian/produk yang tidak ada di file **tidak disentuh**.
- **Semantik `modifier.csv`** (satu baris per opsi; diimpor lebih dulu): kunci (`group_code`, `option_code`), kosong = baru (grup baru dikelompokkan
  menurut `group_name`); kolom grup sama di semua barisnya → `GROUP_FIELDS_MISMATCH`; BR-02-3 lewat `checkGroupRules` CORE_CATALOG-003
  (kode galatnya dipakai apa adanya: min ≤ maks, maks ≥1, `max_qty_per_option` 1–10 ≤ maks, default aktif ≤ maks, grup aktif dapat dipenuhi
  → `MIN_SELECT_UNSATISFIABLE`, opsi `archived` bukan default → `ARCHIVED_DEFAULT`); kode terisi tak dikenal → `CODE_NOT_FOUND`.
  **Validator domain sama:** pratinjau dan penerapan memakai `checkGroupRules` + `ModifierWriter.apply` CORE_CATALOG-003 (grup/opsi dan tautan
  `modifier_groups` dari `menu.csv`); impor CSV tidak punya salinan aturan BR-02-3 sendiri, hanya memetakan galatnya ke `{row, column, code}`.
- **Semua atau tidak sama sekali:** validasi seluruh file dulu → galat 422 `CSV_INVALID {errors: [{row, column, code}]}` (≤100 ditampilkan, nomor
  baris = baris file) tanpa tulisan. `?dryRun=true` → 200 ringkasan `{created, updated, archived, unchanged}` tanpa tulisan/audit.
- **Penerapan (satu transaksi):** bila ada perubahan: panggil **jalur kenaikan versi tunggal** `CoreCatalog.bumpVersionOnce(tx, 'csv_import')`
  milik CORE_CATALOG-003 (F1-CAT-1) **sebelum** upsert diterapkan — ia mengunci + menaikkan `catalog_version` semua outlet tenant (BR-02-11,
  baris lazy di-upsert) dan menyalin harga efektif versi lama per outlet ke `catalog.price_snapshot` (varian + `options.priceDelta`, ERD
  `catalog.price_snapshot`; append-only, untuk hitung ulang order offline F1-OFF), sekali per transaksi walau `ModifierWriter` ikut dipanggil.
  Story ini tidak menulis `catalog_version`/`price_snapshot` sendiri; `CatalogChanged@1 {outletId, reason: 'csv_import'}` satu per outlet ikut
  terbit dari jalur itu (reason pertama dalam transaksi). Skema + entri registry `CatalogChanged@1` milik CORE_CATALOG-003; story ini hanya menambah `'csv_import'` pada enum `reason`. Kemudian upsert, audit ringkasan `catalog.import` (jenis file, hitungan, SHA-256 file)
  + satu audit per varian/opsi yang harga atau namanya berubah (`catalog.variant.update` / `catalog.modifier_option.update`, before/after;
  BR-02-4). Tanpa perubahan → 200 `unchanged`, tanpa versi/event/audit. Order lama tidak berubah (salinan nama/harga, BR-02-4).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** seed A **When** ekspor `menu.csv` lalu impor apa adanya **Then** 200 semua `unchanged`, versi tetap. **When** harga Large diubah ke `39.000` dan baris baru tanpa `sku` (kategori Kopi, produk Es Kopi Susu, varian Regular, harga 25000), file disimpan berpemisah `;` **Then** 200 `updated 1, created 1`, `sku` baru berawalan `V`, audit harga 38.000 → 39.000, `catalog_version` SNP & KMG +1 (v→v+1), 2 `CatalogChanged@1`, 2 `price_snapshot` versi v berisi Large Rp38.000; `CoreCatalog.pricesAt(SNP, v)` → Large Rp38.000, `pricesAt(SNP, v+1)` → Rp39.000 + item baru, versi tak dikenal → `null`; `GET /pos/catalog` memuat item baru; order sebelumnya tetap Rp38.000; impor `unchanged` dan impor 422 → tanpa `price_snapshot` | `catalog-csv.menu.roundtrip` |
| AC2 | **Given** file berisi 1 perubahan valid + harga `32.5` + `sku` tak dikenal + kolom produk tidak sama **When** impor **Then** 422 dengan 3 galat (baris, kolom, kode) dan tidak ada tulisan; tanpa kolom `sku` → 400; 2.001 baris → 413; `dryRun=true` untuk file valid → ringkasan tanpa tulisan | `catalog-csv.validation` |
| AC3 | **Given** `modifier.csv` grup baru "Gula" (min 1, maks 1) dengan 3 opsi, satu default **When** impor lalu `menu.csv` menautkan kodenya ke Aren Palm Latte **Then** grup + tautan tersimpan lewat `ModifierWriter`, versi +1 sekali per impor (satu baris `price_snapshot` per outlet, memuat `options.priceDelta`); 2 default dengan maks 1 → 422 `DEFAULT_EXCEEDS_MAX`; grup "Extra Shot" min 2, `max_qty_per_option` 1, satu opsi aktif → 422 `MIN_SELECT_UNSATISFIABLE`; satu baris opsi `archived` + `is_default` → `ARCHIVED_DEFAULT`; kode galat = kode `checkGroupRules` (CORE_CATALOG-003), sama untuk `dryRun` dan penerapan; `menu.csv` merujuk kode grup tak dikenal → `GROUP_CODE_UNKNOWN` | `catalog-csv.modifier` |
| AC4 | **Isolasi & keamanan.** **Given** `sku` varian tenant B di file tenant A → `SKU_NOT_FOUND`, varian B tidak berubah; ekspor A tidak memuat baris B; nama `=HYPERLINK("x")` diekspor sebagai `'=HYPERLINK("x")` dan diimpor kembali tanpa `'`; Mila (Manager per outlet, memegang `catalog.manage` hanya di SNP) → 403 untuk ekspor dan impor (`{scope:'tenant'}`); dua impor paralel → berurutan, versi naik 2× | `catalog-csv.tenant-isolation`, `catalog-csv.security` |
| AC5 | **Given** `/backoffice/catalog` di Chrome Android (tablet + HP) dan Safari iPad **Then** tombol unduh dengan pilihan "Excel Indonesia (;)" / "Google Sheets (,)" (diingat perangkat), unggah lewat pemilih file (`accept=".csv,text/csv"`), pratinjau `dryRun` otomatis (ringkasan + tabel galat baris/kolom), tombol "Terapkan" baru aktif bila tanpa galat, urutan petunjuk "modifier dulu, lalu menu". Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-catalog-csv.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/catalog/csv.ts`) · Bearer backoffice · izin `catalog.manage`
| Endpoint | Request | Respons |
|---|---|---|
| `GET /catalog/export/{menu\|modifier}.csv?delimiter=comma\|semicolon` | — | 200 `text/csv; charset=utf-8` + `Content-Disposition` |
| `POST /catalog/import/{menu\|modifier}?dryRun=true\|false` | body `text/csv` ≤1 MB | 200 `{ applied: boolean, summary: {created, updated, archived, unchanged} }` · 400 `CSV_HEADER_INVALID` · 403 · 413 `CSV_TOO_LARGE` · 422 `CSV_INVALID {errors}` |
| Unit bersama | `MENU_CSV_COLUMNS`, `MODIFIER_CSV_COLUMNS`, `parseCsv(text) → {delimiter, rows}`, `toCsv(rows, delimiter)` (escape formula), `parseRupiahCell` | — |
| Event | enum `CatalogChangedV1Schema.reason` += `'csv_import'` (skema & registry dari CORE_CATALOG-003) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| catalog.category, product, variant, modifier_group, modifier_option, product_modifier_group | baca / upsert (tanpa DELETE) | tenant |
| catalog.catalog_version, price_snapshot (tabel & penulis milik CORE_CATALOG-003) | tulis hanya lewat `CoreCatalog.bumpVersionOnce` · baca `price_snapshot` lewat facade baru `CoreCatalog.pricesAt` | outlet |
| platform.audit_log, outbox_event | tulis | tenant (+outlet) |
| iam.outlet (daftar outlet tenant), user_outlet_role, role_permission | baca lewat facade core-iam | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±340 baris non-test) | Parser/formatter CSV + sel Rupiah di contracts (±90), ekspor + impor `menu.csv` (validasi, upsert, panggil `bumpVersionOnce`, audit) (±200), facade baca `pricesAt` (±20), kontrak + izin + entri registry core-catalog (±30), test AC1, AC2, AC4 | `packages/contracts/src/catalog/` (termasuk `events.ts`: `reason` += `'csv_import'`), `packages/contracts/src/iam/permission.ts`, `apps/api/src/modules/core-catalog/` (termasuk izin bawaannya), `apps/api/src/permission-registry.ts` + `apps/api/src/permission-registry.test.ts` (diserialkan: satu PR penambah izin per waktu) |
| BE · PR 2 (±150 baris non-test) | Ekspor + impor `modifier.csv` lewat `checkGroupRules` + `ModifierWriter.apply` (CORE_CATALOG-003) + tautan dari `menu.csv`, pemetaan galat ke baris/kolom, test AC3 | `apps/api/src/modules/core-catalog/` |
| FE · PR 3 (±200 baris non-test) | `/backoffice/catalog`: unduh, unggah, pratinjau galat, terapkan, MSW (`mocks/handlers.ts` induk dibuat PR yang merge lebih dulu antara ini dan CORE_CATALOG-004; yang belakangan menambah entri), smoke AC5 | `apps/staff/src/routes/backoffice/`, `apps/staff/src/features/catalog-csv/`, `apps/staff/src/mocks/` |
| QA | Injeksi formula, file besar/rusak (encoding, kutip tak tertutup), `sku` tenant lain, eskalasi Manager | `tests/security/` |

**Di luar scope:** UI CRUD katalog, foto produk, harga per outlet lewat CSV (F4), resep, hapus permanen, impor `.xlsx`.
