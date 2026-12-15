# SIT-01 — Regresi Gelombang 1 lintas modul (BP-01 / BP-02 / BP-04)

**Keputusan awal: GAGAL → LULUS bersyarat** — QA-SIT01-01 tertutup di kode (#113), verifikasi ulang B6 pada stack nyata di SIT-02 (lihat "Status pasca-perbaikan"). Saat uji awal: 0 Blocker, **1 Major (QA-SIT01-01)** pada sinkronisasi SSE `TaxSettingsChanged` → cache katalog POS (`frontend-engineer`). Seluruh isolasi tenant/RLS, auth backoffice & POS, setelan outlet BE+FE, kelola staf BE, `db:seed:demo`, dan suite keamanan lulus 100%. Tanggal 2026-12-14 · branch `test/sit-01` (base `origin/chore/ai-team-planning` `3ed6aed`).

Stack nyata (bukan MSW): Postgres 16 cluster sendiri port **5485** (`$TMPDIR/seduhin-pg-5485`, role `app` NOBYPASSRLS) → `db:migrate` → `db:seed:e1` + `db:seed:demo` (2× idempoten) → API `node apps/api/dist/main.js` port **3485** (`OUTBOX_RELAY=on`, `OUTBOX_WORKER=on`, CORS `:5585`) → Vite `apps/staff` port **5585** (`VITE_API_MOCK=0`, `VITE_API_BASE_URL=http://localhost:3485`). Seluruh proses dimatikan setelah uji; port 5432/5433/3000/5173 tidak disentuh.

## Skenario & Hasil (API & Suite Otomatis)
| Suite (`node --test` / CLI) | BP / Story | Lingkup nyata | Hasil |
|---|---|---|---|
| `tests/security/*.test.mjs` (12 berkas) | IAM-001..010, POS-005/006, SHIFT-002, PLAT-005 | IDOR/RLS, auth PIN & BO, ganti sandi, kelola staf, setelan outlet, log API (`E2E_API_LOG`) | **146/146** (0 skip) |
| `tests/sit/e1-flow.sit.test.mjs` | BP-03 · BP-04 (E1) | Daftar staf, login PIN, buka shift, order tunai KOTA/SINAR/KMG, angka uang, negatif | **13/13** (0 skip) |
| `tests/sit/wave1-cross-module.sit.test.mjs` (baru) | BP-01 · BP-02 · BP-04 | Ganti sandi wajib multi-tenant→pilih tenant→sukarela cabut sesi; pajak non-default (`include`+SC 6%+bulat 500 → Rp74.000) + SSE `TaxSettingsChanged` + order lama imutabel; shift-settings→POS; profil (409 `OUTLET_NOT_IN_SETUP` zona waktu + nama→POS/BO); metode bayar; kelola staf BE→POS PIN/order/reset terkunci/pindah outlet & nonaktif 401 instan; `db:seed:demo` pagar & katalog 6/26/78 + C-1 Rp80.500 | **7/7** (2× run: **7/7**, 0 skip) |
| `db:seed:demo` CLI (2× run + pagar) | BP-01 · BP-02 (E1-seed) | Run 1 baru (6 kat/26 prod/78 var/8 mod/5 staf), run 2 idempoten (sandi tetap); tolak `NODE_ENV=production` & tenant `KOTA` | **LULUS** |

Total `pnpm test:sit` penuh (`tests/security/` + `tests/sit/`): **166 test · 56 suite · 166 lulus · 0 gagal · 0 skip** (101,3 dtk).

## Skenario & Hasil (UI Browser Nyata · Chromium + WebKit)
| Skenario UI (Vite :5585 → API :3485) | BP / Story | Chromium | WebKit |
|---|---|---|---|
| `apps/staff` `e2e:api` (KOTA & SINAR POS, landscape + portrait) | BP-03 · BP-04 | **4/4** | **4/4** |
| B1 · Login BO + ganti sandi wajib (422 rantai tiket brand) + reload refresh | BP-01 · IAM-005/006 | **LULUS** | **LULUS** |
| B2 · Ganti sandi wajib multi-tenant → pilih brand SINAR → reload → Keluar | BP-01 · IAM-005/006 | **LULUS** | **LULUS** |
| B3 · Ganti sandi sukarela → cabut sesi browser kedua (401 saat reload) | BP-01 · IAM-006 | **LULUS** | **LULUS** |
| B4 · Setelan outlet Pajak 5,5% + 409 konflik + Metode bayar 6 metode PATCH + Manager RO/403 | BP-01 · POS-005/006 | **LULUS** | **LULUS** |
| B5 · POS `db:seed:demo` (Sari Lestari PIN, shift Rp300rb, katalog 26 prod, order tunai) | BP-02 · BP-04 | **LULUS** | **LULUS** |
| B6 · POS terbuka (SSE aktif) → BO ubah SC 0%→5% → POS order tunai `Uang pas` | BP-01 → BP-04 | **GAGAL (QA-SIT01-01)** | **GAGAL (QA-SIT01-01)** |
| B7 · Isolasi sesi POS ↔ Backoffice di browser sama + buka kunci PIN `/pos/staff` | BP-01 · IAM-002 | **2/2 LULUS** | **2/2 LULUS** |
| Mobile Pixel 7 BO (`/backoffice`, `/account/password`, `/outlets/:id/settings` 6 metode) | BP-01 · POS-005/006 | **3/3** (0 overflow) | _(target HP = Android)_ |

## Bug
| ID | Tingkat | Repro singkat | Hasil vs harapan | Pemilik |
|---|---|---|---|---|
| **QA-SIT01-01** | **Major** | 1) Buka `/pos` di KOTA·KMG (SC 0%, C-1 Rp77.000), SSE aktif. 2) Dari BO `PUT /api/outlets/{KMG}/tax-settings` naikkan `scBp` 0→500 (C-1 = Rp80.850; pesan *"Berlaku untuk order baru mulai sekarang"*). 3) Tunggu >2,5 dtk (BE mengirim `event: TaxSettingsChanged` via SSE <1 dtk — terverifikasi). 4) Di POS tambah Medium+Large, ketuk **Uang pas** → **Bayar** | **Hasil (Chromium & WebKit):** tombol tetap `Bayar Rp77.000` (cache `useCatalog` 5 mnt); `POST /api/pos/orders` ditolak **422 `INSUFFICIENT_TENDER {payable: 80850}`** (atau tampilkan kembalian keliru). **Akar:** `INVALIDATE_ON` di `apps/staff/src/features/realtime/realtime-sync.tsx` hanya mendaftar `ShiftOpened`, belum `TaxSettingsChanged` (serta `CatalogChanged`) → `[CATALOG_KEY]`. **Harapan (CORE_POS-005):** SSE `TaxSettingsChanged` langsung invalidate `CATALOG_KEY` | `frontend-engineer` |

## Perintah nyata & bukti
- `SEDUHIN_PG_PORT=5485 SEDUHIN_PG_DATA=$TMPDIR/seduhin-pg-5485 bash infra/local-pg/local-pg.sh up` → Postgres 16.15 aktif; `migrate-cli.js` + `e1-cli.js` + `demo-cli.js` (2×).
- `pnpm test:sit` (`E2E_API_LOG`, `E2E_LOGIN_LOG_HMAC_KEY`, `E2E_DEVICE_TOKEN_DEMO`) → `tests 166 · pass 166 · fail 0 · skipped 0`.
- `E2E_API=1 E2E_BASE_URL=http://localhost:5585 pnpm --filter @seduhin/staff e2e:api` → `8 passed (12.5s)`.
- Skrip Playwright SIT nyata Chromium+WebKit (`B1–B7`, `/pos/staff`, Pixel 7) → `17/19` lulus (0 `pageerror`), `2/2` repro **QA-SIT01-01**.

## Status pasca-perbaikan (15 Des 2026, orchestrator)
Keputusan: **LULUS bersyarat** — QA-SIT01-01 tertutup di kode (#113), verifikasi ulang B6 pada stack nyata di SIT-02.

| ID | Status | Bukti |
|---|---|---|
| QA-SIT01-01 | **Tertutup** — PR #113 (`afe873a`, merge `c74e47b`): `INVALIDATE_ON` kini memetakan `TaxSettingsChanged` dan `CatalogChanged` → `CATALOG_KEY` (konstanta kontrak); keranjang menyelaraskan harga dari Query; Bayar tetap aktif saat terkunci (server memutuskan replay/422) | Supervisor APPROVED; `vitest run src/features/realtime src/features/order` 27/27; E2E `sse-invalidate.spec.ts` + CI 4/4 hijau |
| Saran supervisor #113 (minor) | **Terbuka** — `onError` juga meng-invalidate katalog pada `INSUFFICIENT_TENDER` (cadangan bila SSE terlewat di luar `?since`); `OutletModuleEnabled/Disabled` ke `INVALIDATE_ON` saat query modul FE ada (PLATFORM-010 AC6) | Pemilik: frontend-engineer |

**Tindak lanjut:** jalankan ulang B6 pada stack nyata (Chromium + WebKit) dan catat di SIT-02. Pemilik: qa-security-engineer.

## Risiko belum teruji
Perangkat fisik iPad Safari & tablet Android (WebKit ≠ Safari asli) · mode offline POS (Dexie antrean, putus jaringan, bentrok nomor nota, cetak struk) · UI setelan shift (`CORE_SHIFT-002`), profil outlet (`CORE_IAM-009`), dan kelola staf (`CORE_IAM-007`) belum punya layar FE sehingga baru diuji lewat API lintas modul · modifier order di POS UI (belum dibangun) · deploy Cloudflare Tunnel (TLS/HSTS/CSP).
