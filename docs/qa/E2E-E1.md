# E2E E1 lokal — login PIN → buka shift → order tunai (KOTA & SINAR)

**Keputusan: LULUS** (0 Blocker, 0 Major, 2 Minor). Tanggal 2026-12-04 · branch `test/e2e-e1` = `int/E1-stack` (8e89a80) +
merge `feat/E1-staff-ui-api` (a191458), **tanpa konflik** (kontrak & lockfile tidak bentrok; `.claude/` tidak disentuh).
Stack asli: Postgres 16 cluster sendiri port **5434** (role `app` NOBYPASSRLS) → migrate → `db:seed:e1` (kunci Ed25519 sementara,
dihapus setelah uji) → API `:3000` → UI staff Vite (`dev:api`, `VITE_API_MOCK=0`).

## Skenario UI (Playwright `apps/staff/e2e/real-api/`, `E2E_API=1`)
| Skenario | Kafe | Chromium (android-tablet-chrome) | WebKit (ipad-safari) | Bukti |
|---|---|---|---|---|
| Pair token → login PIN → **buka shift** → order tunai → nota | KOTA·SNP·K1 (Sari) | LULUS (DB segar) | LULUS (DB di-reset) | `evidence/E2E-E1/ipad-KOTA-K2-2-buka-shift.jpg` |
| idem | SINAR·SNP·K1 (Dewi) | LULUS | LULUS | — |
| Keranjang KOTA 1 Medium + 1 Large: SC 3.500 · PB1 7.350 · pembulatan −350 · **Total Rp80.500 (C-1)** | KOTA | LULUS | LULUS (K2, iPad) | `android-KOTA-3-keranjang.jpg`, `ipad-KOTA-K2-3/4-*.jpg` |
| Keranjang SINAR 2 Medium + 1 Large (include): PB1 8.091 termasuk · **Rp89.000** | SINAR | LULUS | LULUS | `android-SINAR-3-keranjang.jpg`, `ipad-SINAR-4-nota.jpg` |
WebKit lokal (Playwright webkit-2388) berjalan normal kali ini; WebKit ≠ Safari iPad asli.

## Skenario API + keamanan (`tests/security/e1-api.security.test.mjs`, 18/18 LULUS, 2× jalan)
| Skenario | Hasil (bukti dari API berjalan) |
|---|---|
| C-1 KOTA tunai 100.000 | 201 `SNP-K1-xxxx`, net 70.000 · SC 3.500 · PB1 7.350 · rounding −350 · grandTotal **80.500** · kembali 19.500 |
| SINAR include 2M+1L tunai 100.000 | grandTotal 89.000 · PB1 8.091 · kembali 11.000 |
| Uang kurang (80.000) | 422 `INSUFFICIENT_TENDER` `{payable: 80500}` |
| Replay Idempotency-Key sama + body sama | 201 + `Idempotent-Replayed: true`, order id & `receiptSeq` sama, nomor nota tidak termakan |
| Kunci sama + body beda | 422 `IDEMPOTENCY_KEY_REUSED` |
| 3 request bersamaan kunci sama | 1 order (1× 201 asli + 2× replay, nota sama) |
| Kunci milik KOTA dipakai SINAR | tidak mengembalikan respons KOTA (422 `VARIANT_NOT_FOUND`, tanpa replay) |
| IDOR: SINAR pesan varian KOTA · baca shift dgn `?tenantId/outletId` + header `x-tenant-id` | 422 `VARIANT_NOT_FOUND`; shift/outlet KOTA tidak terlihat; `tenantId/outletId` di body → 400 (strict) |
| Perangkat KOTA login PIN dgn userId Dewi (SINAR) | 401 `INVALID_CREDENTIALS` (tanpa menghitung percobaan) |
| Staf/katalog SINAR | tanpa nama/ID KOTA |
| Token K9 dicabut | 401 `DEVICE_REVOKED` (staf & login PIN) |
| JWT `tid` diubah · `alg:none` · sampah · token perangkat dipakai sbg Bearer | semua 401 |
| Barista (Bima) buka shift / order | 403 |
| PIN salah berulang (Joko @KMG) | `INVALID_CREDENTIALS` (`attemptsLeft` turun) → 423 `PIN_LOCKED` dalam ≤5 percobaan; PIN benar tetap 423 selama 15 mnt |
| tendered −1 / 1e20 / pecahan, qty 0/1000, `unitPrice`, `kind:qris`, tanpa Idempotency-Key | 400 / 4xx |
| CORS origin asing | tanpa `Access-Control-Allow-Origin` |

## Bug
| ID | Tingkat | Repro singkat | Hasil vs harapan | Pemilik |
|---|---|---|---|---|
| QA-E1-01 | Minor | `GET /api/pos/staff`, `POST /api/auth/pin` | Tanpa `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` (respons berisi access token), `Referrer-Policy`; HSTS di edge belum dicek. ASVS L2 V14.4 | backend (header di `create-app`), devops (edge Cloudflare) · **Ditutup oleh PR #10** (bukti: SIT-00 47/47 lokal) |
| QA-E1-02 | Minor | Perangkat KOTA `POST /shifts/open {id: <id shift SINAR>}` | 409 `ID_CONFLICT` → oracle "ID ada di tenant lain" (tanpa data bocor; UUIDv7 74 bit acak → risiko rendah). Harapan: respons tak bisa dibedakan dari ID bebas, atau PK `(tenant_id, id)` | backend · **Ditutup oleh PR #10**: 409 `ID_UNAVAILABLE` generik tanpa details, identik untuk ID tenant sendiri/lain; `ID_CONFLICT` deprecated (bukti: SIT-00 47/47 lokal). Sisa risiko (diterima supervisor): sinyal 201 vs 409 hanya bila penyerang sudah tahu UUIDv7 (74 bit acak) milik tenant lain |
| QA-E1-03 | Minor | Endpoint SSE (menulis lewat `reply.raw`) · respons via edge | Header keamanan PR #10 tidak otomatis untuk SSE (`reply.raw` melewati hook) → wajib dipasang manual saat endpoint SSE dibuat; HSTS belum terpasang → dipasang di edge/Cloudflare. **Terbuka** | backend (SSE), devops (HSTS edge) |

## Perintah
`local-pg.sh up` (5434) · `pnpm build:libs` · `pnpm --filter @seduhin/api db:migrate` / `db:seed:e1` / `build` · `node dist/main.js` ·
`E2E_API=1 pnpm exec playwright test --project=<android-tablet-chrome|ipad-safari>` (2/2 tiap proyek) ·
`node --test 'tests/security/*.test.mjs'` (env `E2E_API_URL`, `E2E_DEVICE_TOKEN_{KOTA,SINAR,KOTA_K2,KOTA_KMG,SINAR_K9}`; API mati → SKIP beralasan).
Semua proses (API, Vite, Postgres 5434) dihentikan; `.env` sementara dihapus; 5432/5433 tidak disentuh.

## Risiko belum teruji
Perangkat nyata (iPad Safari, tablet Android Chrome) · offline/IndexedDB & PWA · cetak struk · access token kedaluwarsa 15 mnt di tengah
order · deploy via Cloudflare Tunnel (header, TLS) · rate limit per perangkat untuk login PIN lintas staf (lockout hanya per staf).
