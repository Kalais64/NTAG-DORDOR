# Uji keamanan CORE_POS-007 (modifier di order + harga dihitung server)

**Keputusan: LULUS** — 0 Blocker / 0 Major / 0 Minor · 0 kebocoran lintas tenant · 0 mutasi tanpa otorisasi.
Basis: uji lokal di head PR #120 `a428b7b` (kini merge, bersama #116); PR di-rebase ke `chore/ai-team-planning` `9ef88a8` dan diverifikasi ulang CI (job Integration, `run-security-tests`) · Lingkungan: Postgres 16 cluster sendiri port **5490** (`$TMPDIR/seduhin-pg-5490`, 5432/5433 tidak disentuh), role `app` NOBYPASSRLS · API `dist/main.js` `:3490` (3000/5173 tidak disentuh) dengan kunci Ed25519 & `LOGIN_LOG_HMAC_KEY` runtime.

## Skenario & hasil (`tests/security/pos007-modifier-order.security.test.mjs` — BP-02.S7, BP-04.S1/S4–S6, BR-02-3/4/11, BR-04-2/3)

| Skenario | Hasil | Temuan / ringkasan | Tingkat | Pemilik |
|---|---|---|---|---|
| Manipulasi harga klien: 22 payload field palsu (`priceDelta`/`unitPrice`/`modifiersTotal`/`gross`/`grandTotal`/`subtotal`/`tax`/`change`/`tenantId`) | **LULUS** (1/1) | Seluruh field asing di root, baris, modifier, & payment ditolak **400 `VALIDATION`** (`strictObject`), 0 tulisan DB | — | — |
| Hitung ulang server: `expectedTotal` rendah, `tendered` kurang, A·SNP (exclude+SC+bulat), `taxable=false`, B·SNP (include), 2 baris varian sama beda modifier, default opsional | **LULUS** (1/1) | `expectedTotal` rendah → **409 `PRICE_CHANGED`**; `tendered` kurang → **422 `INSUFFICIENT_TENDER`**; angka AC1 tepat (`133.500`, kembali `16.500`); default berbayar tak dikirim tidak ditambahkan | — | — |
| IDOR & isolasi opsi/grup (zero oracle): opsi tenant B, produk lain, opsi arsip, grup arsip, tautan dilepas, UUID acak, & arah balik B→A | **LULUS** (1/1) | Keenam sumber mengembalikan **422 `MODIFIER_SELECTION_INVALID`** `{ line: 0, optionId, reason: 'OPTION_UNAVAILABLE' }` seragam tanpa `groupId`/nama/harga; varian B → **422 `VARIANT_NOT_FOUND`** lebih dulu | — | — |
| `GET /pos/catalog` & lintas outlet: decoy header/query (`x-tenant-id`/`x-outlet-id`) & A·KMG vs A·SNP | **LULUS** (1/1) | Decoy diabaikan; grup/opsi arsip & tenant lawan tersembunyi; A·KMG menolak `expectedTotal` A·SNP (**409**, `payable: 127.600`) | — | — |
| Otorisasi & skema token: tanpa auth, `Device`, backoffice JWT, perangkat dicabut, Barista tanpa izin | **LULUS** (1/1) | Skema salah & dicabut → **401**; Barista mengirim `optionId` B → **403 `FORBIDDEN`** sebelum `variantsForSale`/`resolveModifiers` | — | — |
| Aturan grup & galat per grup: `BELOW_MIN`, `ABOVE_MAX`, `OPTION_QTY_ABOVE_MAX`, `DUPLICATE_OPTION` (termasuk beda kapital & asing), multi-baris, cap 100 isu, UUID kapital | **LULUS** (1/1) | Semua **422 `MODIFIER_SELECTION_INVALID`** (bukan 500); duplikat tak dihitung ganda; 120 isu dipotong rapi ke 100; UUID kapital dinormalisasi huruf kecil | — | — |
| Kuantitas & struktur: qty modifier/baris negatif, nol, desimal, >maks (`11`/`1000`), >50 modifier, >100 baris, SQLi `optionId`, `__proto__` | **LULUS** (1/1) | Seluruh input invalid → **400 `VALIDATION`** tanpa tulisan DB atau rekaman idempotensi | — | — |
| Overflow Rupiah `bigint` & batas uang: wire >`RUPIAH_MAX`, `effectiveUnitPrice`, `gross`, SC+PB1 >`RUPIAH_MAX`, multi-baris, total 0, batas valid `924B` (>int32) | **LULUS** (1/1) | Seluruh overflow & total 0 → **400 `VALIDATION`** (bukan 500/CHECK DB); batas `924.000.000.000` lulus **201** tepat tanpa galat float | — | — |
| Idempotensi: replay (+ kunci kapital & urutan kunci JSON), 6 mutasi payload/modifier, rollback saat galat, lintas tenant, & balapan 2× paralel | **LULUS** (1/1) | Replay **201** byte-identik + `Idempotent-Replayed: true`; mutasi → **422 `IDEMPOTENCY_KEY_REUSED`**; 409/422 tak menulis kunci; tenant B terisolasi; paralel → tepat 1 order + 2 modifier | — | — |
| Harga basi (`PRICE_CHANGED`) & snapshot permanen: ubah harga/arsip via `POST /catalog/import/modifier`, ubah pajak via `PUT /outlets/:id/tax-settings`, mutasi pasca-order | **LULUS** (1/1) | Harga/pajak berubah → **409 `PRICE_CHANGED`** (sebelum `INSUFFICIENT_TENDER`, versi naik khusus tenant A); arsip → **422 `OPTION_UNAVAILABLE`**; snapshot `order_line`/`order_line_modifier`/outbox & replay order lama tetap utuh | — | — |
| RLS langsung role `app` (`rolsuper=f`, `rolbypassrls=f`), `FORCE RLS`, hak role lain, append-only, FK komposit 3 kolom, CHECK & UNIQUE DB | **LULUS** (1/1) | Tanpa tenant/`ZERO_UUID`/silang A↔B → 0 baris; `sys_relay`/`sys_boss`/`public` 0 hak; `UPDATE`/`DELETE`/`TRUNCATE` → `permission denied`; INSERT lintas tenant (RLS), lintas outlet (FK 3-kolom), CHECK (`price_delta`/`qty_per_unit`), & UNIQUE ditolak | — | — |
| Karakter kontrol (`singleLineText`) pada `label` order (17 payload NUL/ESC-POS/C0/DEL/C1/LS/PS/trim/41 kar) & CSV modifier, header keamanan, log API | **LULUS** (1/1) | Seluruh kontrol pada `label` → **400 `VALIDATION`**; CSV kontrol → 4xx; header `nosniff`/`DENY`/`CSP default-src 'none'; frame-ancestors 'none'`/`no-store`; 0 byte NUL/stack 500 di log API | — | — |

## Temuan / Bug

| ID | Tingkat | Kelas masalah & repro singkat | Hasil vs harapan | Pemilik | Tindak lanjut |
|---|---|---|---|---|---|
| — | — | 0 temuan Blocker, Major, maupun Minor pada ruang lingkup backend CORE_POS-007 (head PR #120 `a428b7b`). | Seluruh 12 skenario keamanan & 53 test Vitest terkait lulus tanpa galat 500 maupun kebocoran lintas tenant. | — | Siap review supervisor |

## Perintah & ringkasan output

- Lingkungan uji: `SEDUHIN_PG_PORT=5490 SEDUHIN_PG_DATA=$TMPDIR/seduhin-pg-5490 bash infra/local-pg/local-pg.sh up` · `pnpm turbo run build --filter=@seduhin/api` · `migrate-cli.js` · `e1-cli.js` · API `:3490` (`API_PORT=3490`, kunci Ed25519 & HMAC runtime).
- Suite keamanan baru (`tests/security/pos007-modifier-order.security.test.mjs`): **12/12 lulus, 0 gagal, 0 skip** (env kosong: **0 lulus, 0 gagal, 12 skip dinamis**).
- Vitest `@seduhin/contracts` (`orders.modifiers.test.ts` + `modifier-selection.test.ts`): **25/25 lulus** (2 file).
- Vitest `@seduhin/api` unit (`cash-order.modifiers.test.ts`): **3/3 lulus** (1 file) · integrasi Postgres 5490 (`create-order-modifiers.int.test.ts` + `catalog-modifier.resolve.int.test.ts`): **25/25 lulus** (2 file).
- Gerbang kualitas: `pnpm format:check`, `pnpm depcruise` (572 modul, 2771 dependensi, 0 pelanggaran), `pnpm exec eslint --max-warnings=0 tests/security/pos007-modifier-order.security.test.mjs`, `pnpm turbo run lint typecheck test --filter='...[HEAD]'` — semua hijau; Postgres 5490 dimatikan (`local-pg.sh down`) & dihapus, port 5490/3490 bersih.

## Usulan, Permintaan, & risiko belum teruji

- **Usulan:** — (tidak ada perubahan desain atau pagar yang diajukan).
- **Permintaan:** ke `project-manager` / orchestrator — PR #120 siap lanjut review supervisor dari sisi keamanan backend; PR ini bergantung pada merge PR #116 (`feat/CORE_CATALOG-004-modifier-resolve`) dan PR #120 (`feat/CORE_POS-007-modifier-order`).
- **Belum teruji / di luar scope PR #120:** UI sheet modifier, `lineKey` kanonik, migrasi Dexie, & refetch 409 FE (PR 2 `frontend-engineer`, AC4–AC5 pada Android Chrome & iPad Safari nyata); sinkron order offline `CoreCatalog.pricesAt`/`price_mismatch` (F1-OFF); diskon + `discountOverrideToken` (CORE_POS-008); cetak modifier ke printer ESC/POS & AirPrint (G1-10).
