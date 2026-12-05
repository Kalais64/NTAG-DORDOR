# SIT-00 — E1 lintas modul (BP-03 → BP-04) · KOTA & SINAR + regresi

**Keputusan: LULUS bersyarat** — alur bisnis & isolasi tenant 100% lulus (0 Blocker, 0 Major); 3 test merah = 2 bug Minor
lama yang **belum diperbaiki** (QA-E1-01, QA-E1-02), sengaja dibiarkan gagal sampai diperbaiki. Tanggal 2026-12-05 ·
branch `test/sit-00` (HEAD fbf0f33). Melengkapi `docs/qa/E2E-E1.md` (UI Playwright + 18 skenario API) tanpa mengulang.

Stack asli: Postgres 16 cluster sendiri port **5436** (5434 sedang dipakai worktree agen lain → tidak disentuh; 5432/5433
tidak disentuh), role `app` NOBYPASSRLS → `db:migrate` → `db:seed:e1` (kunci Ed25519 sementara) → API `node dist/main.js` :3010.

## Skenario
| File (`node --test`) | BP / story | Isi | Hasil |
|---|---|---|---|
| `tests/sit/e1-flow.sit.test.mjs` | BP-03 · CORE_IAM-001 · CORE_SHIFT-001 · BP-04 CORE_POS-003 | Per kafe: daftar staf → login PIN (900 dtk, izin) → buka shift (kas awal default, kirim ulang id → 200 asli) → order tunai (angka acuan E1-seed, kembalian, nota berurutan, `businessDate` = shift) → uang pas / kurang 1 rupiah. KMG owner Rina (setelan default, C-2 77.000). Negatif: tanpa shift → 409 `NO_OPEN_SHIFT`; staf outlet lain → 403 | **13/13** |
| `tests/security/e1-api.security.test.mjs` (regresi) | E2E-E1 | 18 skenario uang/idempotensi/IDOR/auth | **18/18** |
| `tests/security/e1-isolation-input.security.test.mjs` | isolasi + input | IDOR arah KOTA→SINAR, keranjang campuran, probe route by-id, auth wajib di semua endpoint, format Idempotency-Key, SQLi/HTML/JSON rusak/prototype pollution → 4xx, PIN tipe salah | **10/11** (merah: QA-E1-01; hijau setelah PR #10) |
| `tests/security/e1-sit00.security.test.mjs` (baru) | token habis di tengah order | Token kedaluwarsa bertanda tangan **sah** → 401 `UNAUTHENTICATED` (order/shift/katalog); 401 tidak memakan Idempotency-Key (login ulang + kunci sama → 201 asli, nota +1, lalu replay); respons hilang + token diganti → kunci sama = replay, tidak dobel | **3/3** |
| idem | header (QA-E1-01) | Referrer-Policy, nosniff di respons data & galat, tanpa X-Powered-By | merah (bug) → hijau, ditutup PR #10 |
| idem | oracle (QA-E1-02) | Buka shift dgn ID shift SINAR di KOTA·K2 | merah: 409 `ID_CONFLICT` → hijau: 409 `ID_UNAVAILABLE` generik, ditutup PR #10 |

Total 2× jalan berturut-turut, DB sama: **47 test · 44 lulus · 3 gagal (bug terbuka) · 0 skip** — hasil stabil. Di branch PR #10 (`fix/e1-hardening`): **47/47 lulus** lokal.

## Bug
| ID | Tingkat | Repro singkat | Hasil vs harapan | Pemilik |
|---|---|---|---|---|
| QA-E1-01 (ditutup PR #10) | Minor | `POST /api/auth/pin`, `GET /api/pos/staff`, respons 401 | Tanpa `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` (respons token), `Referrer-Policy`. Harapan: header global di `create-app` (mis. hook `onSend` Fastify) | backend; HSTS/edge → devops |
| QA-E1-02 (ditutup PR #10; kode kini `ID_UNAVAILABLE`) | Minor | KOTA·K2 tanpa shift: `POST /shifts/open {id: <shift SINAR>}` | 409 `ID_CONFLICT`, padahal ID belum ada → 201: keberadaan ID tenant lain terdeteksi. Harapan: PK `(tenant_id, id)` atau respons setara | backend |
| QA-SIT00-01 | Minor (QA) | `node --test tests/security/ tests/sit/` (paralel default) | Gagal acak: file berbagi perangkat/shift/nota seed. Sementara: `--test-concurrency=1`; usulan: skrip `test:sit` di root `package.json` | qa (test) · devops (skrip) |

Koreksi test milik QA (belum pernah di-commit, ekspektasinya keliru, bukan pelemahan): (1) probe by-id menganggap path yang
dipantulkan 404 Fastify (`Cannot GET <url>`) sebagai kebocoran → path dibuang sebelum dicek, data SINAR lain tetap dicek;
(2) `GET /pos/staff` dengan access token PIN diharapkan 401, padahal CORE_IAM-001 AC3 memakainya → diganti test "diterima,
hanya staf outlet sendiri".

## XSS → token perangkat di IndexedDB (analisis, tanpa ubah kode app)
| Temuan | Dampak | Rekomendasi (pemilik: frontend + devops) |
|---|---|---|
| `apps/staff/index.html` & `vite.config.ts` tanpa CSP; ada 1 skrip inline (tema) | Satu XSS di origin staff membaca `db.device` (Dexie): token perangkat **tanpa `exp`**, berlaku sampai dicabut (`token_version`) → login PIN dari luar perangkat; access token PIN hanya di memori (15 mnt) | CSP lewat header edge/API statis: `default-src 'self'; script-src 'self' 'sha256-<skrip tema>'; connect-src 'self' <API>; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'` + `Trusted-Types` (Chromium). Tidak ada `dangerouslySetInnerHTML` di `apps/staff/src` (dicek) |
| Token perangkat tidak terikat perangkat | Token curian dipakai di mesin lain | Fase berikut: rotasi token perangkat + dicabut otomatis bila dipakai dari IP/UA berbeda (setelan), atau WebCrypto non-extractable key (DPoP-like) |

## Perintah
`npx pnpm@12.25.1 install --frozen-lockfile --offline` · `SEDUHIN_PG_PORT=5436 SEDUHIN_PG_DATA=.local/pg5436 local-pg.sh up` ·
`pnpm build:libs` · `pnpm --filter @seduhin/api db:migrate|db:seed:e1|build` · `node dist/main.js` (API_PORT=3010) ·
`node --test --test-concurrency=1 tests/sit/ tests/security/` (env `E2E_API_URL`, `E2E_DEVICE_TOKEN_*`, opsional
`E2E_AUTH_JWT_KEYS` = kunci API uji lokal). Sesudahnya: API di-kill, `pg_ctl stop`, data dir + env/kunci sementara dihapus.

## Risiko belum teruji
Perangkat nyata iPad Safari / tablet Android · offline (Dexie, putus jaringan, bentrok nota dua perangkat) & PWA · cetak struk ·
token habis di UI (alur 401 → PIN ulang di layar, hanya API yang diuji) · deploy Cloudflare Tunnel (TLS, HSTS, CSP di edge) ·
rate limit login PIN per perangkat lintas staf · tutup shift & rekap (BP-03 akhir, BP-09) belum dibangun.
