# CORE_CATALOG-002 — Katalog lewat CSV: ekspor → edit → impor (`modifier.csv` lalu `menu.csv`, upsert per kunci, tanpa hapus)
**Modul:** CORE_CATALOG · **BP:** BP-02.S1–S3, S7; BR-02-1..5, BR-02-11, BR-02-13, BR-01-8 · **Backlog:** G1-7 (U1, F3) · **Estimasi:** ≤1 hari agen
· **Status:** Draft (review)
**Dependensi:** F1-CAT-1/2 (tabel & aturan modifier BR-02-3), CORE_IAM-005 (sesi backoffice), PLATFORM-006 (`outbox.add`), PLATFORM-011 (audit),
CORE_IAM-002 (registry izin) · **Dibutuhkan oleh:** onboarding pilot (menu kafe dimuat sebelum go-live)
**Konteks (≤5):** `CLAUDE.md`, `BP-02` (BR-02-13), `ERD.md` §3–5, `CORE_CATALOG-001.md`, `E1-seed.md`.

**User story:** Sebagai Owner, saya mengunduh menu sebagai CSV, mengeditnya di Excel/Google Sheets (harga baru, item baru, arsipkan item),
lalu mengunggahnya kembali; saya melihat ringkasan perubahan dan semua galat per baris sebelum diterapkan, dan tidak ada item yang terhapus.

## Aturan
- **Izin** `catalog.manage` (bawaan Owner & Manager, didaftarkan core-catalog di registry izin CORE_IAM-002), dicek di **level tenant**:
  hanya penugasan "semua outlet" (katalog milik tenant, BR-02-1). Impor diserialkan `pg_advisory_xact_lock('catalog.import:' + tenant)`.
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
  → `GROUP_CODE_UNKNOWN`; tautan produk diganti sesuai daftar (urutan = urutan tampil). Varian/produk yang tidak ada di file **tidak disentuh**.
- **Semantik `modifier.csv`** (satu baris per opsi; diimpor lebih dulu): kunci (`group_code`, `option_code`), kosong = baru (grup baru dikelompokkan
  menurut `group_name`); kolom grup sama di semua barisnya → `GROUP_FIELDS_MISMATCH`; BR-02-3 (min ≤ maks, maks ≥1, default aktif ≤ maks,
  opsi `archived` bukan default → `ARCHIVED_DEFAULT`); kode terisi tak dikenal → `CODE_NOT_FOUND`.
- **Semua atau tidak sama sekali:** validasi seluruh file dulu → galat 422 `CSV_INVALID {errors: [{row, column, code}]}` (≤100 ditampilkan, nomor
  baris = baris file) tanpa tulisan. `?dryRun=true` → 200 ringkasan `{created, updated, archived, unchanged}` tanpa tulisan/audit.
- **Penerapan (satu transaksi):** bila ada perubahan: kunci + naikkan `catalog_version` semua outlet tenant (BR-02-11; `UPDATE … RETURNING`,
  baris lazy di-upsert), **lalu salin harga efektif versi lama per outlet ke `catalog.price_snapshot`** (append-only, `ON CONFLICT DO NOTHING`;
  ERD §3, untuk hitung ulang order offline F1-OFF) **sebelum** upsert diterapkan; kemudian upsert, satu `CatalogChanged@1
  {outletId, reason: 'csv_import'}` per outlet (didaftarkan bila belum ada), audit ringkasan `catalog.import` (jenis file, hitungan, SHA-256 file)
  + satu audit per varian/opsi yang harga atau namanya berubah (`catalog.variant.update` / `catalog.modifier_option.update`, before/after;
  BR-02-4). Tanpa perubahan → 200 `unchanged`, tanpa versi/event/audit. Order lama tidak berubah (salinan nama/harga, BR-02-4).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** seed A **When** ekspor `menu.csv` lalu impor apa adanya **Then** 200 semua `unchanged`, versi tetap. **When** harga Large diubah ke `39.000` dan baris baru tanpa `sku` (kategori Kopi, produk Es Kopi Susu, varian Regular, harga 25000), file disimpan berpemisah `;` **Then** 200 `updated 1, created 1`, `sku` baru berawalan `V`, audit harga 38.000 → 39.000, `catalog_version` SNP & KMG +1 (v→v+1), 2 `CatalogChanged@1`, 2 `price_snapshot` versi v berisi Large Rp38.000; `CoreCatalog.pricesAt(SNP, v)` → Large Rp38.000, `pricesAt(SNP, v+1)` → Rp39.000 + item baru, versi tak dikenal → `null`; `GET /pos/catalog` memuat item baru; order sebelumnya tetap Rp38.000; impor `unchanged` dan impor 422 → tanpa `price_snapshot` | `catalog-csv.menu.roundtrip` |
| AC2 | **Given** file berisi 1 perubahan valid + harga `32.5` + `sku` tak dikenal + kolom produk tidak sama **When** impor **Then** 422 dengan 3 galat (baris, kolom, kode) dan tidak ada tulisan; tanpa kolom `sku` → 400; 2.001 baris → 413; `dryRun=true` untuk file valid → ringkasan tanpa tulisan | `catalog-csv.validation` |
| AC3 | **Given** `modifier.csv` grup baru "Gula" (min 1, maks 1) dengan 3 opsi, satu default **When** impor lalu `menu.csv` menautkan kodenya ke Aren Palm Latte **Then** grup + tautan tersimpan, versi +1; 2 default dengan maks 1 → 422; mengarsipkan opsi default → `ARCHIVED_DEFAULT`; `menu.csv` merujuk kode grup tak dikenal → `GROUP_CODE_UNKNOWN` | `catalog-csv.modifier` |
| AC4 | **Isolasi & keamanan.** **Given** `sku` varian tenant B di file tenant A → `SKU_NOT_FOUND`, varian B tidak berubah; ekspor A tidak memuat baris B; nama `=HYPERLINK("x")` diekspor sebagai `'=HYPERLINK("x")` dan diimpor kembali tanpa `'`; Mila (Manager per outlet) → 403; dua impor paralel → berurutan, versi naik 2× | `catalog-csv.tenant-isolation`, `catalog-csv.security` |
| AC5 | **Given** `/backoffice/catalog` di Chrome Android (tablet + HP) dan Safari iPad **Then** tombol unduh dengan pilihan "Excel Indonesia (;)" / "Google Sheets (,)" (diingat perangkat), unggah lewat pemilih file (`accept=".csv,text/csv"`), pratinjau `dryRun` otomatis (ringkasan + tabel galat baris/kolom), tombol "Terapkan" baru aktif bila tanpa galat, urutan petunjuk "modifier dulu, lalu menu". Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-catalog-csv.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/catalog/csv.ts`) · Bearer backoffice · izin `catalog.manage`
| Endpoint | Request | Respons |
|---|---|---|
| `GET /catalog/export/{menu\|modifier}.csv?delimiter=comma\|semicolon` | — | 200 `text/csv; charset=utf-8` + `Content-Disposition` |
| `POST /catalog/import/{menu\|modifier}?dryRun=true\|false` | body `text/csv` ≤1 MB | 200 `{ applied: boolean, summary: {created, updated, archived, unchanged} }` · 400 `CSV_HEADER_INVALID` · 403 · 413 `CSV_TOO_LARGE` · 422 `CSV_INVALID {errors}` |
| Unit bersama | `MENU_CSV_COLUMNS`, `MODIFIER_CSV_COLUMNS`, `parseCsv(text) → {delimiter, rows}`, `toCsv(rows, delimiter)` (escape formula), `parseRupiahCell` | — |
| Event | `CatalogChangedV1Schema { outletId, reason: 'csv_import' \| … }` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| catalog.category, product, variant, modifier_group, modifier_option, product_modifier_group | baca / upsert (tanpa DELETE) | tenant |
| catalog.catalog_version | tulis (+1 per outlet tenant, upsert lazy) | outlet |
| catalog.price_snapshot (baru; RLS + FORCE, `app` SELECT/INSERT saja) | tulis (harga versi yang digantikan) · baca facade `CoreCatalog.pricesAt` | outlet |
| platform.audit_log, outbox_event | tulis | tenant (+outlet) |
| iam.outlet (daftar outlet tenant), user_outlet_role, role_permission | baca lewat facade core-iam | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±370 baris non-test) | Parser/formatter CSV + sel Rupiah di contracts (±90), ekspor + impor `menu.csv` (validasi, upsert, versi, audit, event) (±200), migrasi + penulis `price_snapshot` di jalur kenaikan versi + facade `pricesAt` (±50), kontrak + izin (±30), test AC1, AC2, AC4 | `apps/api/drizzle/`, `packages/contracts/src/catalog/`, `packages/contracts/src/events/`, `apps/api/src/modules/core-catalog/` (termasuk registry izinnya) |
| BE · PR 2 (±180 baris non-test) | Ekspor + impor `modifier.csv` + validasi BR-02-3 + tautan dari `menu.csv`, test AC3 | `apps/api/src/modules/core-catalog/` |
| FE · PR 3 (±200 baris non-test) | `/backoffice/catalog`: unduh, unggah, pratinjau galat, terapkan, MSW, smoke AC5 | `apps/staff/src/routes/backoffice/`, `apps/staff/src/features/catalog-csv/`, `apps/staff/src/mocks/` |
| QA | Injeksi formula, file besar/rusak (encoding, kutip tak tertutup), `sku` tenant lain, eskalasi Manager | `tests/security/` |

**Di luar scope:** UI CRUD katalog, foto produk, harga per outlet lewat CSV (F4), resep, hapus permanen, impor `.xlsx`.
