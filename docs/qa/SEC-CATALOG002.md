# Uji keamanan CORE_CATALOG-002 (ekspor & impor CSV katalog `menu.csv` & `modifier.csv`)

**Keputusan: LULUS** — 0 Blocker / 0 Major / 0 kebocoran lintas tenant / 0 kebocoran token / 0 galat 500; **1 Minor** (`QA-CAT002-01`) — **sudah diperbaiki** di PR #118 (lihat *Status pasca-perbaikan*).
Basis: `692260c` (`feat/CORE_CATALOG-002-csv-2`, PR #110 di atas ekspor PR #108 di `chore/ai-team-planning`) · Lingkungan: Postgres 16 cluster sendiri port **5488** (`$TMPDIR/seduhin-pg-5488`, 5432/5433 tidak disentuh), role `app` NOBYPASSRLS · API `dist/main.js` `:3488` dengan kunci Ed25519 & `LOGIN_LOG_HMAC_KEY` runtime.

## Skenario & hasil (`tests/security/catalog002-csv.security.test.mjs` — BP-02.S1–S3/S7, BR-02-1..5/11/13, BR-01-8)

| Skenario | Hasil | Temuan / ringkasan | Tingkat | Pemilik |
|---|---|---|---|---|
| Isolasi tenant ekspor (`menu.csv` & `modifier.csv`, `,`/`;`), header keamanan & `Content-Disposition` | **LULUS** (1/1) | Ekspor A↔B & KOTA↔SINAR 0 baris lawan; `text/csv; charset=utf-8`, `attachment`, `nosniff`, `DENY`, `CSP`, `no-store`, tanpa `X-Powered-By` | — | — |
| Isolasi tenant impor (`sku`, `modifier_groups`, `group_code`, `option_code` milik tenant B) | **LULUS** (1/1) | Semua → **422 `CSV_INVALID`** (`SKU_NOT_FOUND`/`GROUP_CODE_UNKNOWN`/`CODE_NOT_FOUND`) **byte-identik** dengan kode acak; DB A/B & audit utuh | — | — |
| Decoy header (`x-tenant-id`/`x-outlet-id`/`x-forwarded-tenant`) & query ekstra (`?tenantId=`/`?outletId=`/`?delimiter=tab`) | **LULUS** (1/1) | Decoy header diabaikan; query ekstra/nilai salah pada seluruh rute → **400 `VALIDATION`** (`z.strictObject`) | — | — |
| Otorisasi `catalog.manage` & `@PermissionScope({scope:'tenant'})` pada 4 rute + cabut izin instan | **LULUS** (1/1) | Owner, Manager `'all'`, & kustom `'all'` → 200; Manager per-outlet, Kasir, Barista, tanpa peran, izin lain, & `catalog.manage` per-outlet → **403 `FORBIDDEN`**; cabut izin efektif instan pada JWT sama | — | — |
| Lintas skema token (tanpa Auth, POS PIN, `Device`, refresh, `alg:none`, Ed25519 palsu, expired) & user `disabled` | **LULUS** (1/1) | Seluruhnya ditolak **401 `UNAUTHENTICATED`** pada keempat rute tanpa menyentuh DB katalog | — | — |
| CSV / Formula Injection OWASP (`=`, `+`, `-`, `@`, `\t` 0x09, `\r` 0x0D) & `sort_order` negatif pada ekspor `,`/`;` + roundtrip | **LULUS** (1/1) | Seluruh 6 pemicu pada `menu.csv` & `modifier.csv` dinetralkan dengan awalan `'` (termasuk ber-kutip RFC 4180); impor ulang roundtrip `applied:false` tanpa menggandakan `'` | — | — |
| Karakter kontrol/NUL (`\0`, ESC/POS `\x1b`/`\x1d`, C0/C1, NEL, LS/PS, `\n`/`\r`) di nama, SKU, harga, & header | **LULUS** (1/1) | Seluruh baris data → **422 `CSV_INVALID`** (`TEXT_INVALID`/`PRICE_INVALID`), header → **400 `CSV_HEADER_INVALID`** (0 galat 500, 0 mutasi DB, 0 byte NUL di log API) | Minor (`QA-CAT002-01`, ditutup) | backend-engineer |
| Encoding (UTF-8 + BOM, byte non-UTF-8/UTF-16/Latin-1/overlong, pemisah `,`/`;`, urutan kolom, kutip rusak, `Content-Type`) | **LULUS** (1/1) | Ekspor selalu BOM `EF BB BF` + CRLF; impor terima BOM/tanpa BOM, CRLF/LF, `,`/`;`, Unicode; byte rusak/kosong/header salah → **400 `CSV_HEADER_INVALID`**; kutip rusak → **422 `ROW_MALFORMED`**; CT salah → **400** | — | — |
| Berkas besar (>1 MiB `Content-Length` auth/unauth & `chunked`), batas 2.000 vs 2.001 baris | **LULUS** (1/1) | `1.048.577` byte & stream `chunked` >1 MiB → **413 `CSV_TOO_LARGE`**; `2.000` baris `dryRun` → 200; `2.001` baris (`menu`/`modifier`) → **413 `CSV_TOO_LARGE`** | — | — |
| Kolom berlebih/kurang (termasuk 500.000 koma <1 MiB) & batas pemangkasan galat ≤100 | **LULUS** (1/1) | 500k koma: baris kosong semua dilewati (**200** `applied:false`), baris berisi → **422** `ROW_MALFORMED`, header → **400**; <50 ms tanpa 500/OOM; 150 baris invalid dipangkas tepat **100** galat (`CSV_MAX_ERRORS`) | — | — |
| Harga Rupiah `bigint` (negatif, desimal, float, nol depan, overflow `>RUPIAH_MAX`) | **LULUS** (1/1) | 18 payload invalid → **422 `PRICE_INVALID`** di menu & modifier; `0`, `32.000`, `32,000`, `Rp 45.000`, `999999999999` tersimpan `bigint` eksak | — | — |
| Aturan grup modifier (`MIN_SELECT_UNSATISFIABLE` baru & parsial, `DEFAULT_EXCEEDS_MAX`, `ARCHIVED_DEFAULT`, dll.) | **LULUS** (1/1) | Seluruh pelanggaran BR-02-3 & `DEFAULT_VARIANT_MULTIPLE` parsial → **422 `CSV_INVALID`** konsisten di `dryRun` & penerapan, 0 mutasi DB | — | — |
| `dryRun=true`, atomisitas 422, & idempotensi impor ulang | **LULUS** (1/1) | `dryRun` & campuran valid+invalid → 0 tulisan; impor ulang ekspor identik (`menu`/`modifier`) → `applied:false`, 0 bump versi/snapshot/outbox/audit | — | — |
| Audit ubah harga (`variant`/`modifier_option`/`import` + SHA-256) & imutabilitas + CHECK DB role `app` | **LULUS** (1/1) | Audit `before`/`after` + `actor_user_id` + SHA-256 tepat; `app` ditolak `UPDATE`/`DELETE` `audit_log` & `price_snapshot` serta `DELETE` 7 tabel katalog (`permission denied`); CHECK Rupiah aktif | — | — |
| Impor paralel balapan (`pg_advisory_xact_lock` deterministik, 2× berbeda, & 2× identik) | **LULUS** (1/1) | `holdLock` menahan koneksi `app` deterministik; 2× paralel berbeda (`menu` ‖ `modifier`) → keduanya 200, versi +2, 6 snapshot, 0 lost update; 2× identik → `[false, true]`, versi +1 | — | — |
| RLS langsung role `app` (`rolsuper=f`, `rolbypassrls=f`) pada 8 tabel `catalog.*` & `platform.audit_log` + cek kebocoran log | **LULUS** (1/1) | Tanpa tenant & `ZERO_UUID` → 0 baris di 9 tabel; A↔B 0 baris silang; `UPDATE` silang 0 baris; `INSERT` silang ditolak `WITH CHECK`; 0 token bocor di `E2E_API_LOG` | — | — |

## Temuan / Bug

| ID | Tingkat | Kelas masalah & repro singkat | Hasil vs harapan | Pemilik | Tindak lanjut |
|---|---|---|---|---|---|
| **QA-CAT002-01** | **Minor** | **Unbounded Error Message Reflection (`CSV_HEADER_INVALID`).** Kirim `POST /catalog/import/menu` dengan header tunggal tak sah sepanjang 1 MiB (`"a".repeat(1_048_576)`) atau memuat kontrol (`sku\x00,...`). | Respons **400 `CSV_HEADER_INVALID`** memantulkan mentah seluruh kolom tak sah di `message` (`len=1.048.657`, termasuk `\u0000`). Akar: `parseCsvUpload` (`apps/api/src/modules/core-catalog/application/catalog-import-parse.ts:44`) menyisipkan `${h}` tanpa batas panjang/sanitasi. Tidak memicu 500/XSS (`nosniff` + JSON + `CSP`), tetapi memperbesar respons/log tak perlu. Harapan: potong `h` (≤40 kar) & buang karakter kontrol, atau hilangkan nilai mentah dari `message`. | backend-engineer | **Ditutup** — PR #118 (`db656cf`, merge `9ef88a8`) |

## Status pasca-perbaikan (18 Des 2026)

| ID | Perbaikan | Bukti |
|---|---|---|
| QA-CAT002-01 | `echoSafe` (`core-catalog/application/echo-safe.ts`): buang `\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}`, potong ≤40 code point + `…`; dipakai di galat header `catalog-import-parse.ts` | PR #118 merge `9ef88a8`: unit `echo-safe.test.ts` (4 test) + `catalog-csv.menu.int.test.ts` (header ±900 KB + NUL → pesan ≤120 kar, tanpa NUL); CI 4/4 lulus; supervisor APPROVED |
| Regresi suite ini | Blok 4 menambah header ±900 KB + NUL dan memeriksa `message` ≤120 kar & tanpa `\p{Cc}` untuk ketiga header rusak | Diperketat saja (pagar ditambah, tidak ada assertion dihapus) |

Usulan (2) `singleLineText` sebelum `.trim()` tetap terbuka (non-blocking, perilaku sekarang aman).

## Perintah & ringkasan output

- Lingkungan uji: `SEDUHIN_PG_PORT=5488 SEDUHIN_PG_DATA=$TMPDIR/seduhin-pg-5488 bash infra/local-pg/local-pg.sh up` · `pnpm turbo run build --filter=@seduhin/api` · `migrate-cli.js` · `e1-cli.js` · API `:3488`.
- Suite keamanan baru (`tests/security/catalog002-csv.security.test.mjs`): **16 test (7 blok) — 16 lulus, 0 gagal, 0 skip** (`7,55s`, 0 error di log API); env kosong: **0 lulus, 0 gagal, 16 skip dinamis**.
- Vitest `CORE_CATALOG-002` (Postgres 5488): `@seduhin/contracts` (`csv.test.ts` + `modifier.test.ts`) **2 file, 12/12 lulus** · `@seduhin/api` (`catalog-csv.export`/`menu`/`modifier.int.test.ts`) **3 file, 8/8 lulus** · `http-tenant-guards.int.test.ts` **16/16 lulus**.
- Gerbang kualitas: `pnpm format:check`, `pnpm depcruise`, `pnpm exec eslint --max-warnings=0 tests/security/catalog002-csv.security.test.mjs`, `pnpm turbo run lint typecheck test --filter='...[HEAD]'` — semua hijau; cluster Postgres 5488 dimatikan (`local-pg.sh down`) dan dihapus pasca-uji.

## Usulan, Permintaan, & risiko belum teruji

- **Usulan (butuh putusan supervisor):** (1) ~~Rapikan `QA-CAT002-01`~~ selesai di PR #118; (2) Pertimbangkan validasi `singleLineText` sebelum `.trim()` di `rowReader` (`catalog-import-parse.ts:68`) bila ingin perilaku penolakan `\t`/`\n`/`\r`/`U+2028` tepi sel seragam dengan endpoint JSON (saat ini di-trim aman sehingga DB tetap 0 karakter kontrol).
- **Permintaan:** ke `project-manager` catat hasil LULUS + penutupan `QA-CAT002-01`.
- **Belum teruji / di luar scope:** UI FE `/backoffice/catalog` AC5 (unduh/unggah/pratinjau) di tablet Android Chrome & Safari iPad nyata; perilaku klien browser atas respons awal 413 (`Connection: close` tanpa drain body >1 MiB) lewat HTTP/1.1 langsung (uji ini memakai `node:http` agar tidak terputus `write ECONNRESET` di `fetch`/undici).
