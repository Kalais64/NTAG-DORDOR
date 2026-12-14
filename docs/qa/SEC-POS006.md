# Uji keamanan CORE_POS-006 (setelan metode bayar outlet GET/PATCH)

**Keputusan awal: GAGAL → kini LULUS** (lihat "Status pasca-perbaikan"). Saat uji awal: 0 Blocker / 0 kebocoran lintas tenant / 0 kebocoran kredensial; **1 Major** (`QA-POS006-01`, dengan test otomatis gagal di suite) ke `backend-engineer`, tidak diperbaiki di PR ini.
Basis: `386143c` (`chore/ai-team-planning`, memuat PR #91 `2010bec`) · Lingkungan: Postgres 16 cluster sendiri port **5473** (`$TMPDIR/seduhin-pg-5473`, 5432/5433 tidak disentuh), role `app` NOBYPASSRLS · API `dist/main.js` `:3073` dengan kunci Ed25519 & `LOGIN_LOG_HMAC_KEY` runtime.

## Skenario & hasil (`tests/security/pos006-payment-methods.security.test.mjs` — BP-01.S3/S7, BR-01-8, BR-04-7)

| Skenario | Hasil | Temuan / ringkasan | Tingkat | Pemilik |
|---|---|---|---|---|
| IDOR `outletId` lintas tenant & manipulasi path (A↔B, uppercase, UUID nol/acak, non-UUID, SQLi, body `{}`) | **LULUS** (1/1) | Semua **404 `NOT_FOUND`** byte-identik; DB target utuh; 0 audit baru; guard jalan sebelum `ZodBody` | — | — |
| IDOR `methodId` lintas tenant (B), lintas outlet sendiri (A2 lewat A1), `qris_dynamic`, non-UUID/SQLi | **LULUS** (1/1) | Semua **404 `NOT_FOUND`** byte-identik; `GET` menyembunyikan `qris_dynamic`; body `{}` di `methodId` B vs acak → 400 byte-identik | — | — |
| Otorisasi `@RequiresPermission`/`@PermissionScope`: Manager (`canEdit=false`, PATCH/outlet lain 403), Kasir/Barista/tanpa peran, lintas izin setelan, pemisahan baca/tulis, cabut izin instan | **LULUS** (1/1) | Semua tanpa izin → **403 `FORBIDDEN`** (sebelum `ZodBody`); lintas izin `shift`/`iam` ditolak; cabut izin berlaku instan pada JWT sama | — | — |
| Decoy header/query (`x-tenant-id`/`x-outlet-id`/`?outletId=`), lintas skema token (PIN POS, `Device`, refresh, `alg:none`, kunci palsu) & user `disabled` | **LULUS** (1/1) | Decoy diabaikan; seluruh token salah skema & user `disabled` → **401 `UNAUTHENTICATED`** sebelum `resolveOutlet` (walau target B) | — | — |
| Validasi `Zod` strict: field ekstra/kolom internal/enum asing (`kind`/`provider`/`credentialId`), body `{}`, JSON rusak, tipe salah, batas label 1–30 & trim | **LULUS** (1/1) | Seluruh input invalid → **400 `VALIDATION`** tanpa mutasi DB/audit; batas 1 & 30 kar setelah trim lulus | — | — |
| Aturan bisnis `cash` (selalu aktif walau semua non-tunai mati, tanpa `requiresReference`), agregator manual, & `qris_dynamic` tanpa kredensial BYO-keys | **LULUS** (1/1) | `cash` nonaktif → **422 `CASH_ALWAYS_ACTIVE`**; `requiresReference` pada `cash` → **422 `NOT_APPLICABLE`**; agregator manual aktif 200; `qris_dynamic` (`credential_id=null`) terkunci **404** | — | — |
| Karakter kontrol (NUL `0x00`, ESC/POS `0x1B`/`0x1D`, C0/C1) & pemisah baris (`\n`/`\r`/`U+2028`/`U+2029`/`U+0085`) pada `label` | **GAGAL** (0/1) | `QA-POS006-01`: NUL → **500 `INTERNAL`** + byte biner di log API; ESC/POS, C0/C1, & baris baru → **200 OK** tersimpan di DB & audit | **Major** | backend-engineer |
| Payload HTML/script (`<script>alert(1)</script>`) di `label` & header keamanan respons | **LULUS** (1/1) | Respons JSON dengan `nosniff`, `X-Frame-Options: DENY`, `CSP: default-src 'none'`, `Cache-Control: no-store` | — | — |
| Kebocoran kredensial & kolom internal (`credential_id`, `provider`, token sesi) di respons HTTP, `audit_log`, & `E2E_API_LOG` | **LULUS** (1/1) | Respons tepat 6 field kontrak; **0** kemunculan `credential_id` sentinel, `midtrans`, maupun token sesi di respons/audit/log API | — | — |
| Audit `pos.payment_method.update` (same tx, `entity_id` kanonik huruf kecil, before/after, 0 outbox), no-op tanpa tulisan/audit, konkurensi 2× `PATCH` paralel (`FOR UPDATE`) | **LULUS** (1/1) | Audit lengkap & berantai utuh saat paralel (field sama & field berbeda, 0 lost update); no-op tidak menyentuh `updated_at`/audit | — | — |
| Imutabilitas & CHECK DB sebagai role `app` (`UPDATE`/`DELETE` `audit_log`, `DELETE` metode, CHECK `code`/`qris_expiry_minutes`) | **LULUS** (1/1) | Mutasi/hapus riwayat & metode ditolak `permission denied`; CHECK DB menolak `code` invalid & `qris_expiry_minutes` 10/61 | — | — |
| RLS langsung role `app` (`rolsuper=f`, `rolbypassrls=f`) pada `pos.outlet_payment_method` & `platform.audit_log` | **LULUS** (1/1) | Tanpa tenant / UUID nol → 0 baris; A↔B 0 baris lawan; `UPDATE` silang 0 baris; `INSERT` silang ditolak `WITH CHECK` | — | — |

## Temuan / Bug (tidak diperbaiki di PR ini)

| ID | Tingkat | Kelas masalah & repro singkat | Hasil vs harapan | Pemilik | Tindak lanjut |
|---|---|---|---|---|---|
| **QA-POS006-01** | **Major** | **Unhandled NUL Byte (500) & Stored ESC/POS Control-Character / Line-Break Injection** (kelas sama dengan `QA-SET-01` PR #81). Kirim `PATCH /outlets/{outletId}/payment-methods/{methodId}` dengan `label` memuat `\u0000`, ESC/POS (`\x1bp\x01\x19\xfa`, `\x1dV\x01`, `\x1b@`), C0/C1 (`\x07`/`\x08`/`\x7f`/`\u009b`), `\n`/`\r`, atau `U+2028`/`U+2029`/`U+0085`. Test gagal: `[QA-POS006-01]` di `tests/security/pos006-payment-methods.security.test.mjs`. | NUL → **500 `INTERNAL`** (galat PG UTF-8 `0x00` + byte biner di log `ApiErrorFilter`); 10 payload ESC/POS, C0/C1, & baris baru → **200 OK** tersimpan (padahal `label` dicetak di struk ESC/POS ADR-004 & UI satu baris). Akar: `PaymentMethodLabelSchema` (`packages/contracts/src/pos/payment-method.ts:49`) memakai `z.string().trim().min(1).max(30)` tanpa filter kontrol `singleLineText` (`packages/contracts/src/iam/outlet.ts:40`). Harapan: tolak semua **400 `VALIDATION`** tanpa mutasi DB/audit. | backend-engineer | Wajib sebelum Done; test `[QA-POS006-01]` akan hijau pasca-fix |

## Perintah & ringkasan output

- Lingkungan uji: `SEDUHIN_PG_PORT=5473 SEDUHIN_PG_DATA=$TMPDIR/seduhin-pg-5473 bash infra/local-pg/local-pg.sh up` · `pnpm turbo run build --filter=@seduhin/api` · `migrate-cli.js` · `e1-cli.js` · API `:3073` (`API_PORT=3073`).
- Suite keamanan baru (`tests/security/pos006-payment-methods.security.test.mjs`): **12 test — 11 lulus, 1 gagal (`[QA-POS006-01]`), 0 skip** (env kosong: **0 lulus, 0 gagal, 12 skip dinamis**).
- Vitest CORE_POS-006 (Postgres 5473): `@seduhin/contracts` `src/pos/payment-method.test.ts` **4/4 lulus** · `@seduhin/api` `test/payment-methods.int.test.ts` **4/4 lulus**.
- Gerbang kualitas: `pnpm format:check`, `pnpm depcruise`, `pnpm exec eslint --max-warnings=0 tests/security/pos006-payment-methods.security.test.mjs`, `pnpm turbo run lint typecheck test --filter='...[HEAD]'` — semua hijau; cluster Postgres 5473 dimatikan (`pg_ctl stop`) dan dihapus pasca-uji.

## Usulan, Permintaan, & risiko belum teruji

- **Usulan (butuh putusan supervisor):** (1) Ekstrak `singleLineText` ke helper bersama di `packages/contracts/src/common/` agar seluruh field teks satu baris (`outlet.ts`, `payment-method.ts`, dsb.) konsisten bebas regresi NUL/ESC-POS; (2) Tambah CHECK constraint DB `kind <> 'cash' or (is_active and not requires_reference)` pada `pos.outlet_payment_method` sebagai pertahanan berlapis.
- **Permintaan:** ke `backend-engineer` perbaiki `QA-POS006-01` (wajib sebelum Done CORE_POS-006); ke `project-manager` catat tiket `QA-POS006-01`.
- **Belum teruji / di luar scope:** endpoint `GET /pos/snapshot` (belum ada di codebase); aktivasi `qris_dynamic` dengan kredensial BYO-keys Midtrans (`payment_credential`, pasca-pilot); cetak label berisi `<`/`&` di AirPrint HTML & printer ESC/POS G1-10; UI bagian "Metode bayar" di tablet Android/iPad nyata.

## Status pasca-perbaikan (14 Des 2026, orchestrator)
| ID | Status | Bukti |
|---|---|---|
| QA-POS006-01 | **Tertutup** — PR #96 (`8a5e433`): `PaymentMethodLabelSchema` = `singleLineText(30)` dari helper bersama `packages/contracts/src/common/text.ts` | Rebase di atas `8a5e433`: `[QA-POS006-01]` ✔; seluruh suite keamanan 132/132, 0 skip (Postgres 5475, API `:3075`) |
| Usulan 1 (helper bersama) | **Diterima** — dikerjakan di PR #96 | `iam/outlet.ts` mengekspor ulang helper yang sama, tanpa duplikat |
| Usulan 2 (CHECK `cash` aktif & tanpa referensi) | **Ditunda** (supervisor) — satu-satunya jalur ubah sudah dijaga `FOR UPDATE` + 422; default kolom dan fixture lama melanggar CHECK | Pemicu: migrasi berikutnya pada `pos.outlet_payment_method`, atau jalur tulis kedua ke `kind`/`is_active`/`requires_reference` |
| Usulan PR #96 (CHECK anti-kontrol di DB) | **Ditolak** (supervisor) — semua jalur tulis lewat Zod/konstanta, Postgres menolak NUL, dan tiga kolom itu tidak menutup teks cetak lain | Gantinya: sapuan Zod (baris berikut) + encoder cetak G1-10 membuang C0/DEL/C1 |

**Tindak lanjut di luar story ini (dari pembacaan kode, belum diuji lewat HTTP):** `label` order (`packages/contracts/src/pos/orders.ts`) dan
`reason` buka PIN (`packages/contracts/src/iam/index.ts`) belum memakai filter karakter kontrol; kemungkinan kelas masalah yang sama.
Pemilik: backend-engineer (perbaikan), qa-security-engineer (konfirmasi).

Keputusan setelah perbaikan: **LULUS** — 0 temuan terbuka untuk CORE_POS-006.
