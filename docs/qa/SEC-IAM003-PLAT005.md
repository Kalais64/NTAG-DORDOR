# Uji keamanan CORE_IAM-003 + PLATFORM-005 (staf nonaktif, refresh token berotasi)

**Keputusan: LULUS** (uji ulang 2026-12-08 sore). Run pertama GAGAL (1 Major, QA-P005-01: pencabutan family tidak
atomik terhadap rotasi berjalan, basis `6ed6962`); diperbaiki di PR #48 (`438dfc0`, migrasi `0020_auth_session_family_lock`:
advisory lock per family + pagar DB) dan diverifikasi ulang oleh test di bawah. Basis uji ulang `438dfc0`
(`chore/ai-team-planning`) · Postgres 16 cluster sendiri port **5454** (5432/5433 tidak disentuh), role `app` NOBYPASSRLS ·
API `dist/main.js` :3054 dengan kunci Ed25519 sementara · jam asli (tenggang 30 dtk default, tidak dipalsukan).

## Skenario (black-box terhadap API berjalan + fixture SQL)
| File | Isi | Hasil |
|---|---|---|
| `tests/security/iam003-user-status.security.test.mjs` | Token staf nonaktif di 5 endpoint Bearer → 401 seragam, tanpa order/idempotency; daftar staf & login PIN; refresh → family revoked + audit `auth.session_revoked`; aktif lagi: family tetap mati | 1/1 |
| idem | **Balapan** order POS yang sudah lolos AuthGuard (dibekukan di INSERT `pos.order`) vs penonaktifan → **201, ter-commit utuh**; request berikutnya & replay kunci sama → 401 | 1/1 |
| idem | **Balapan** refresh berjalan vs penonaktifan → 200, tetapi access token hasilnya 401 pada pemakaian pertama, family berakhir revoked | 1/1 |
| `tests/security/plat005-refresh.security.test.mjs` | Rotasi: klaim dari token perangkat, `no-store`, tanpa id sesi, DB hanya SHA-256; refresh token ≠ Bearer | 1/1 |
| idem | Tenggang dipakai 2× → 401 + family revoked + 1 audit · pakai ulang setelah 31 dtk (jam asli) · 5 refresh paralel → tepat 2×200, 3×401, 1 audit | 3/3 |
| idem | Token K1 dari K2 / outlet KMG / tenant SINAR (dan sebaliknya) → 401, token tidak terpakai; logout lintas perangkat/tenant tanpa efek; perangkat revoked → `DEVICE_REVOKED`, pending → `DEVICE_INVALID` | 2/2 |
| idem | RLS `iam.auth_session` sebagai `app`: tanpa konteks 0 baris; konteks A tidak melihat/ubah/sisip baris B; DELETE ditolak | 1/1 |
| idem | Logout → refresh 401, idempoten, Bearer ditolak · enumerasi 5 jenis penolakan → status/body/header identik · body strict (`tenantId` dll.) → 400 · token/hash tidak ada di log API, `audit_log`, `outbox_event`, `idempotency_record` | 4/4 |
| idem | **Balapan pencabutan family vs rotasi** (logout; pakai ulang) | **2/2** (0/2 sebelum #48 → QA-P005-01) |

Total `node --test --test-concurrency=1 tests/security/ tests/sit/` (50 security + 13 SIT): **63/63 lulus, 0 skip**, 3× ulang
suite penuh hijau; 4 test balapan (`--test-name-pattern=balapan`) 5× ulang: 4/4 tiap kali (rotasi 200 + logout 204 / pakai ulang
401, family seluruhnya `revoked`). Sebelum #48: 61/63, 2 gagal deterministik.

## Bug
| ID | Tingkat | Repro singkat | Hasil vs harapan | Pemilik |
|---|---|---|---|---|
| QA-P005-01 · **DITUTUP** (PR #48, `438dfc0`; diverifikasi ulang 2/2 test balapan, 5× ulang) | **Major** | Kunci baris token R1 dari koneksi lain → `POST /auth/refresh` R1 (tertahan di UPDATE rotasi) → `POST /auth/logout` R1 (tertahan di UPDATE cabut family) → lepas kunci | Logout 204 tetapi token baru hasil rotasi tetap `active` dan bisa di-refresh (200). Sama untuk deteksi pakai ulang: 401 + audit, tetapi token yang baru terbit selamat → rantai penyerang/klien tetap hidup s.d. 16 jam. Akar: `revokeFamily` (READ COMMITTED) memakai snapshot awal statement, baris yang di-INSERT transaksi rotasi yang commit belakangan tidak ikut dicabut. Jalur `auth.session_revoked` (staf nonaktif) memakai fungsi yang sama. Harapan: refresh/logout diserialkan per family, mis. `pg_advisory_xact_lock(hashtext(family_id))` atau `SELECT … FOR UPDATE` atas baris family sebelum cek/rotasi/cabut, + test integrasi balapan | backend |
| QA-P005-02 · **DITUTUP** (story PLATFORM-005 baris 21 diselaraskan BA di `e07f234`: aktor = perangkat pengirim, entity = user; test memeriksa `actor_user_id` kosong + `actor_device_id`) | Minor (dok) | Picu pakai ulang, baca `platform.audit_log` | `actor_user_id` kosong, `actor_device_id` = perangkat, `entity_id` = user. Story AC menulis "aktor user". Implementasi lebih tepat (pengirim bisa penyerang); selaraskan story/ERD | business-analyst |

## Catatan (bukan bug, sesuai story)
| # | Temuan | Tindak lanjut |
|---|---|---|
| C1 | Order yang sudah lolos AuthGuard saat staf dinonaktifkan **tetap ter-commit** (atomik). Sesuai CORE_IAM-003 "request pertama berikutnya"; jendela = durasi satu request | Diterima; bila ingin nol jendela: cek ulang status di transaksi bisnis (`FOR SHARE` baris user) — usulan ke backend, bukan wajib |
| C2 | Nonaktif lalu aktif lagi **tanpa** refresh di antaranya → family lama hidup lagi (fixture SQL tidak mencabut sesi) | Wajib di G1-6: use case nonaktifkan staf mencabut `auth_session` di transaksi yang sama + test (BA: AC G1-6; backend) |
| C3 | ≥3 refresh paralel tanpa single-flight → family dicabut (AC2b) | FE: single-flight wajib terbukti di smoke AC5 |
| C4 | Token `rotated` curian dipakai <30 dtk memberi rantai saudara yang tidak terdeteksi | Trade-off tenggang (Okta sama); setelan `auth.refresh_reuse_grace_seconds` bisa 0 |

## Perintah
`initdb` + `local-pg.sh up` (SEDUHIN_PG_PORT=5454, data di `$TMPDIR`) · `tsc -p tsconfig.build.json` (contracts, api) ·
`node dist/platform/db/migrate-cli.js` · `node dist/seed/e1-cli.js` · `node dist/main.js` (API_PORT=3054, log ke file) ·
`node --test --test-concurrency=1 tests/security/ tests/sit/` dengan env `SEDUHIN_API_URL`, `E2E_API_URL`, `E2E_DEVICE_TOKEN_*`,
`E2E_DB_URL` (superuser DB uji), `E2E_APP_DB_URL` (role app), `E2E_PSQL`, `E2E_API_LOG`. Sesudahnya API dihentikan, cluster 5445 di-stop
dan dihapus, kunci sementara dihapus. Run pertama memakai port 5445/:3045, cara sama.

## Risiko belum teruji
Status perangkat `retiring` (ADR-003) belum ada di kode · alur 401 → login dengan keranjang utuh di iPad Safari/Android nyata (FE AC5) ·
penyimpanan refresh token di IndexedDB terhadap XSS (CSP belum ada, lihat SIT-00) · rate limit `/auth/refresh` (token 256-bit, risiko rendah).
