# Uji lokal Seduhin — panduan untuk pemilik

Tujuan: menjalankan Seduhin di Mac sendiri lalu mencoba kasir (POS) dua kafe contoh: **KOTA** (harga belum termasuk pajak,
service charge, pembulatan) dan **SINAR** (harga sudah termasuk pajak). Semua perintah diketik di **Terminal**, dari folder repo,
branch `chore/ai-team-planning`. Database Seduhin memakai port **5433**; cluster **5432** milik Anda tidak disentuh.
Diverifikasi QA 2026-12-07 dari checkout bersih (cluster uji port 5439): semua langkah di bawah lulus, test otomatis 47/47 + 8/8.

## 1. Prasyarat (sekali saja)
1. Node.js ≥ 22.13 (`node --version`) dan PostgreSQL 16 Homebrew: `brew install postgresql@16` (tidak perlu `brew services`).
2. pnpm 12.25.1: `npm install -g pnpm@12.25.1`. Tanpa instal global: ganti setiap `pnpm` di panduan ini dengan
   `npx pnpm@12.25.1`. (Corepack tidak ada di Node 25 ke atas.)
3. Ambil kode terbaru: `git fetch origin && git checkout chore/ai-team-planning && git pull`
4. Buat `.env` dengan kunci login sementara (`AUTH_JWT_KEYS` **dan** `LOGIN_LOG_HMAC_KEY` **wajib** — API menolak start bila salah satunya kosong):
   ```
   grep -Ev '^(AUTH_JWT_KEYS|LOGIN_LOG_HMAC_KEY)=' .env.example > .env
   node -e "const d=new Date(),k=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'der'}).toString('base64');console.log('AUTH_JWT_KEYS=k'+d.getFullYear()+String(d.getMonth()+1).padStart(2,'0')+':'+k)" >> .env
   echo "LOGIN_LOG_HMAC_KEY=$(openssl rand -base64 32)" >> .env
   ```
   Bila `.env` sudah ada dari uji sebelumnya tapi belum punya `LOGIN_LOG_HMAC_KEY`, cukup jalankan baris terakhir saja.
   `.env` tidak pernah di-commit (sudah di `.gitignore`). Kunci JWT diganti → ulangi langkah 2.5 (token lama tidak berlaku).
5. Browser untuk test otomatis: `pnpm install` dulu (langkah 2.1), lalu `pnpm --filter @seduhin/staff exec playwright install chromium webkit`.

## 2. Menyalakan (tiap kali uji) — 3 jendela Terminal
**Terminal 1** (persiapan; biarkan terbuka untuk test):
1. `pnpm install`
2. `pnpm db:local:up` — menyalakan Postgres Seduhin port 5433 (data di `.local/pg`). Diakhiri 4 baris `..._URL=`.
3. `set -a; source .env; set +a` — memuat isi `.env` ke Terminal ini (ulangi bila membuka Terminal baru).
4. `pnpm db:migrate` — diakhiri `migrasi selesai`.
5. `pnpm --filter @seduhin/api db:seed:e1 | tee .local/token.txt` — data contoh 2 kafe + **token perangkat** (disimpan di
   `.local/token.txt`, tidak ikut git). Aman diulang: data sama, kunci PIN terbuka lagi, nomor nota tetap lanjut.

**Terminal 2** (API): `pnpm --filter @seduhin/api start` → tunggu `Nest application successfully started`. Cek: `curl localhost:3000/health` → `{"status":"ok"}`. Semua endpoint lain memakai prefix **`/api`** (mis. `http://localhost:3000/api/auth/login`, `/api/bo/me`, `/api/outlets/<id>/tax-settings`); hanya `/health` yang tanpa `/api`.

**Terminal 3** (aplikasi staf & kasir, API nyata lintas origin `:5173` → `:3000`): `pnpm --filter @seduhin/staff dev:api` → tunggu `Local: http://localhost:5173/`. Mode ini menyetel `VITE_API_MOCK=0` dengan `VITE_API_BASE_URL` bawaan `http://localhost:3000`.

## 3. Coba di browser (Chrome atau Safari)
1. Buka `http://localhost:5173/pos/dev-device`. Salin token baris `KOTA·SNP·K1` dari `.local/token.txt` (teks panjang setelah
   label, diawali `eyJ`), tempel, **Simpan token**. Layar masuk menampilkan *Senopati · SNP · WIB*.
2. Ketuk **Sari**, PIN **111111**. Shift belum dibuka → layar *Buka Shift*, kas awal Rp200.000 → **Buka Shift**.
   (Shift sudah terbuka dari uji sebelumnya → langsung ke layar kasir.)
3. Order C-1: ketuk *Aren Palm Latte* **Medium** (Rp32.000) dan **Large** (Rp38.000) masing-masing sekali. Harus tampil:
   Subtotal Rp70.000 · Service charge 5% Rp3.500 · PB1 10% Rp7.350 · Pembulatan −Rp350 · **Total Rp80.500**.
4. Ketik `100000` di *Nominal lain* → **Bayar Rp80.500** → nota **LUNAS · SNP-K1-000N**, Tunai Rp100.000, **Kembalian Rp19.500**.
   Ketuk **Order baru**.

| # | Skenario | Langkah | Hasil yang diharapkan |
|---|---|---|---|
| S1 | Uang kurang | Order C-1, ketik `80000` | Tertulis *Uang kurang*, tombol Bayar tidak bisa ditekan |
| S2 | Kafe SINAR (harga termasuk pajak) | `/pos/dev-device`, token `SINAR·SNP·K1`, Dewi 111111, buka shift; *Iced Americano* Medium 2× + Large 1×, **Uang pas** | *Pettarani · SNP · WITA*; PB1 10% termasuk Rp8.091; **Total Rp89.000**; kembalian Rp0; menu & staf KOTA tidak terlihat |
| S3 | PIN salah 5× terkunci | Token `KOTA·KMG·K1`, ketuk Joko, PIN `000000` 5× | Percobaan 1–4: *PIN salah. Sisa percobaan: 4…1*; ke-5: *PIN terkunci. Coba lagi pukul HH.MM WIB* (15 menit). PIN benar `333333` tetap ditolak. Buka kunci: ulangi langkah 2.5 |
| S4 | Tablet dicabut | Token `SINAR·SNP·K9 (revoked)` | Layar masuk: *Perangkat ini sudah dicabut. Hubungi pemilik.* |
| S5 | Satu tablet satu kafe | Token KOTA terpasang, coba PIN Dewi | Dewi tidak ada di daftar; staf hanya dari outlet perangkat itu |

PIN lain (data contoh, bukan rahasia): Rina owner KOTA 900001 · Bima barista 222222 (tidak boleh buka shift/order) · Andi owner SINAR 900002.

### 3b. Backoffice (akun dibuat lewat CLI `provision:tenant` + `outlet:create`)
Seed E1 hanya membuat data kasir/POS; akun login backoffice dibuat lewat CLI operator (API tetap menyala dengan `OUTBOX_RELAY=on` & `OUTBOX_WORKER=on`, `.env` termuat di Terminal 1):
1. Buat tenant + akun Owner (sandi sementara `tempPassword` dicetak **sekali** di stdout JSON):
   ```
   node apps/api/dist/cli.js provision:tenant --code DEMO --name "Kopi Demo" --owner-email owner@demo.id --owner-name "Pemilik Demo" --note "uji lokal"
   ```
2. Buat outlet (handler outbox `OutletCreated` otomatis menyiapkan setelan pajak & metode bayar bawaan dalam ±1–2 detik):
   ```
   node apps/api/dist/cli.js outlet:create --tenant-code DEMO --code SNP --name "Senopati" --note "uji lokal"
   ```
3. Ganti kata sandi sementara wajib lewat API (prefix `/api`; sandi baru ≥15 karakter, bukan pola/umum/nama brand):
   - `curl -sS -X POST http://localhost:3000/api/auth/login -H 'Content-Type: application/json' -d '{"email":"owner@demo.id","password":"<tempPassword>"}'` → HTTP `403` `PASSWORD_CHANGE_REQUIRED` memuat `details.changeTicket`.
   - `curl -sS -X POST http://localhost:3000/api/auth/password/change -H 'Content-Type: application/json' -d '{"changeTicket":"<changeTicket>","currentPassword":"<tempPassword>","newPassword":"<sandi-baru-min-15-kar>"}'` → HTTP `200`.
4. Buka `http://localhost:5173/backoffice/login`, masuk dengan `owner@demo.id` + sandi baru → **Setelan outlet** → ubah & klik **Simpan** pada *Pajak & service charge* (harus muncul *Tersimpan (versi …)*) dan **Simpan metode bayar** pada *Metode bayar* (harus muncul *Setelan metode bayar tersimpan.*). Muat ulang halaman untuk memastikan perubahan bertahan.

## 4. Test otomatis (Terminal 1, API & aplikasi kasir tetap menyala)
1. Muat token: (ulangi `set -a; source .env; set +a` bila Terminal baru)
   ```
   export E2E_DEVICE_TOKEN_KOTA=$(grep '^KOTA·SNP·K1' .local/token.txt | cut -f2)
   export E2E_DEVICE_TOKEN_KOTA_K2=$(grep '^KOTA·SNP·K2' .local/token.txt | cut -f2)
   export E2E_DEVICE_TOKEN_KOTA_KMG=$(grep '^KOTA·KMG·K1' .local/token.txt | cut -f2)
   export E2E_DEVICE_TOKEN_SINAR=$(grep '^SINAR·SNP·K1' .local/token.txt | cut -f2)
   export E2E_DEVICE_TOKEN_SINAR_K9=$(grep '^SINAR·SNP·K9' .local/token.txt | cut -f2)
   export E2E_AUTH_JWT_KEYS="$AUTH_JWT_KEYS"
   ```
2. Setelah S3 (PIN terkunci) jalankan dulu langkah 2.5 agar kunci terbuka, lalu `pnpm test:sit` → `tests 47 · pass 47 · fail 0 · skipped 0`
   (alur dua kafe, angka uang, isolasi tenant, idempotensi, serangan login/token). Test `SKIP` = API mati atau token kosong.
3. UI di tablet tiruan (Chrome Android + iPad WebKit, lintas origin ke API nyata): pastikan `.env` sudah dimuat (`DATABASE_URL` dipakai suite backoffice untuk `provision:tenant` + `outlet:create` saat runtime), lalu jalankan `E2E_BASE_URL=http://localhost:5173 pnpm --filter @seduhin/staff e2e:api`
   → `16 passed` (8 test POS `e1-cash-order.spec.ts` + 8 test backoffice `bo-settings.spec.ts`: login, `PUT` pajak/SC, `PATCH` metode bayar, muat ulang). Khusus backoffice saja: `E2E_BASE_URL=http://localhost:5173 pnpm --filter @seduhin/staff e2e:api bo-settings` → `8 passed`. Tanpa `E2E_BASE_URL`, Playwright menyalakan Vite sendiri di `:5174` (`VITE_API_MOCK=0`, lintas origin ke `:3000` — pastikan `API_CORS_ORIGINS` mencakup `http://localhost:5174`).

## 5. Mematikan
1. Terminal 2 dan 3: tekan **Ctrl+C**.
2. Terminal 1: `pnpm db:local:down` → `local-pg: berhenti`. Data tetap tersimpan untuk uji berikutnya.
3. Opsional, mulai dari nol: `pnpm db:local:reset` (**menghapus semua data uji Seduhin**, port 5433 saja), lalu langkah 2.3–2.5.

## 6. Fitur gelombang 1 (diisi saat story merge ke `chore/ai-team-planning`)
| Story | Status | Cara cek |
|---|---|---|
| PLATFORM-011 audit | merged (#20) | Setelah S3, di Terminal 1 (`.env` dimuat): `PGPASSWORD="$POSTGRES_PASSWORD" /opt/homebrew/opt/postgresql@16/bin/psql -h 127.0.0.1 -p 5433 -U postgres -d seduhin_dev -c "select a.occurred_at, t.code as kafe, a.action, a.result, a.after from platform.audit_log a join platform.tenant t on t.id = a.tenant_id order by a.occurred_at desc limit 10;"` → baris `KOTA · auth.pin_locked · ok · {"lockedUntil": …, "maxAttempts": 5}`. Query sama dengan `PGPASSWORD="$DB_MIGRATOR_PASSWORD" … -U migrator` → 0 baris (RLS berlaku) |
| PLATFORM-006 relay outbox | PR #21 (review) | _(diisi saat merge)_ |
| PLATFORM-007 worker event | belum | _(diisi saat merge)_ |
| PLATFORM-005 refresh token | belum | _(diisi saat merge)_ |
| PLATFORM-008 SSE realtime | belum | _(diisi saat merge)_ |
| PLATFORM-009 / -010 modul per outlet | belum | _(diisi saat merge)_ |
| CORE_IAM-002 blokir PIN & buka kunci Manager | belum | _(diisi saat merge)_ |
| CORE_IAM-004 / CORE_POS-004 outlet baru + setelan bawaan | belum | _(diisi saat merge)_ |

## 7. Bila ada masalah
| Gejala | Penyebab · solusi |
|---|---|
| `Unable to find package manager binary` | pnpm tidak terpasang global → langkah 1.2 atau pakai `npx pnpm@12.25.1` |
| `Cannot find module '@seduhin/contracts'` | Migrasi dijalankan per paket sebelum build → pakai `pnpm db:migrate` dari folder repo (membangun pustaka dulu) |
| `MIGRATOR_DATABASE_URL wajib diisi` | `.env` belum dimuat di Terminal ini → langkah 2.3 |
| `Konfigurasi API tidak valid: LOGIN_LOG_HMAC_KEY` | `.env` belum memiliki `LOGIN_LOG_HMAC_KEY` (base64 ≥32 byte) → langkah 1.4, lalu jalankan ulang API |
| `404` pada `/auth/...` atau `/outlets/...` | Semua endpoint API memakai prefix `/api` (mis. `/api/auth/login`); hanya `/health` tanpa `/api` |
| `OUTLET_NOT_READY` / 409 pada outlet baru | Outbox `OutletCreated` belum selesai diproses → pastikan `OUTBOX_RELAY=on` & `OUTBOX_WORKER=on` di API, tunggu ±1–2 detik |
| `port 5433 sudah dipakai server lain` | Cluster Seduhin dari folder lain masih menyala → `pnpm db:local:down` di folder itu |
| *Token perangkat tidak dikenali* / 401 | Token dari kunci lama → API pakai `.env` yang sama, ulangi langkah 2.5, salin token baru |
| `pnpm test:sit` gagal di PIN | Joko masih terkunci dari S3 → langkah 2.5, ulangi test |

Belum bisa diuji lokal: perangkat nyata (iPad Safari, tablet Android), mode offline, cetak struk, tutup shift & rekap (belum dibangun).
