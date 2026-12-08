# CORE_IAM-001 — Login PIN kasir di perangkat terpasang + lockout
**Modul:** CORE_IAM (+ AuthGuard & `DeviceStatusPort` di `platform/auth`, adapter di core-device) · **BP:** BP-03.S1, BR-01-9, BR-01-11 · **Estimasi:** ≤1 hari agen · **Status:** Approved (E1) · Amandemen ADR-003 di akhir: Draft (review)
**Dependensi:** PLATFORM-001 · **Dibutuhkan oleh:** CORE_SHIFT-001 (`CoreIam.outletClock`), CORE_CATALOG-001, CORE_POS-002, CORE_POS-003
**Konteks (≤5):** `CLAUDE.md`, `BP-01` (BR-01-9/11), `ERD.md` §4–5, `E1-seed.md`, `ARCHITECTURE.md` §4–5.

**User story:** Sebagai kasir, saya memilih nama dan memasukkan PIN 6 digit di tablet kasir outlet saya, agar bisa bertransaksi tanpa
email/kata sandi, sementara tenant dan outlet ditentukan oleh perangkat, bukan oleh isian saya.

## Aturan
- Token perangkat = JWT bertanda tangan server, header `kid` (kunci dari keyring, untuk rotasi), klaim `{typ: device, tid, oid, did, ver}`.
  Setiap pemakaian: tanda tangan valid dengan kunci `kid` yang dikenal, `device.status = active`, dan `ver = device.token_version`.
  Mencabut/menerbitkan ulang token menaikkan `token_version`. E1: token dicetak seed; UI pairing di luar scope. Tenant/outlet **hanya** dari token ini.
- Salah PIN: satu `UPDATE … RETURNING` atomik menaikkan `pin_failed_count` (dan mengisi `pin_locked_until = now + auth.pin_lock_minutes`
  saat mencapai `auth.pin_max_attempts`, hitungan direset, `audit_log` `auth.pin_locked`), sehingga percobaan paralel tidak lolos batas.
  Selama terkunci semua percobaan (termasuk PIN benar) → 423, kunci tidak diperpanjang. PIN benar saat tidak terkunci → hitungan 0.
  Setelan dibaca dari `platform_setting` (cache ≤60 dtk). `device.last_seen_at` ditulis paling cepat tiap 60 dtk.
- Access token JWT 15 menit `{sub: userId, tid, oid, did, ver, kind: pos_pin}` (`ver` disalin dari token perangkat); modul aktif tidak
  dimuat di token.
- Status perangkat diperiksa **di setiap request** oleh AuthGuard (token perangkat dan access token PIN) lewat port DI
  `DeviceStatusPort` yang didefinisikan di `platform/auth` dan diimplementasikan `core-device` (`platform/` tetap tidak mengimpor modul).
  Perangkat dicabut atau `ver` usang → request langsung ditolak, tanpa menunggu access token kedaluwarsa.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** perangkat A·SNP·K1 aktif, Sari kasir SNP **When** `POST /auth/pin {userId: Sari, pin: 111111}` dengan token K1 **Then** 200, JWT berklaim `tid=A, oid=SNP, did=K1, sub=Sari`, `exp` = +15 mnt, izin `shift.open, pos.order.create, pos.payment.cash`; body berisi `tenantId`/`outletId` → 400 (skema strict) | `pin-login.success` |
| AC2 | **Given** `auth.pin_max_attempts=3`, `auth.pin_lock_minutes=5` (non-default) **When** Sari salah PIN 3× **Then** 401 `attemptsLeft` 2, 1, lalu 423 `PIN_LOCKED` `lockedUntil=t+5m`; PIN benar pada t+4m59s → 423; pada t+5m → 200; satu baris audit `auth.pin_locked`. 5 percobaan salah paralel → kunci tetap tepat sekali. Dengan default (5/15) kunci terjadi di percobaan ke-5 selama 15 mnt | `pin-login.lockout` (jam palsu) |
| AC3 | **Given** token perangkat **When** (a) perangkat B·SNP·K9 `revoked`, (b) satu klaim diubah sehingga tanda tangan tidak cocok, (c) `ver` lebih kecil dari `device.token_version`, (d) `kid` tidak ada di keyring **Then** (a) 401 `DEVICE_REVOKED`, (b–d) 401 `DEVICE_INVALID`; tidak ada yang menambah `pin_failed_count`. **Given** Sari memegang access token PIN yang masih berlaku di A·SNP·K1 **When** K1 diubah ke `revoked` (atau `token_version` dinaikkan) lalu Sari memanggil `GET /pos/staff` atau endpoint lain **Then** 401 `DEVICE_REVOKED` (atau `DEVICE_INVALID`) pada request pertama berikutnya, sebelum token kedaluwarsa | `device-token.verification`, `auth-guard.device-status` |
| AC4 | **Given** token perangkat A **When** login dengan `userId` Dewi (tenant B, PIN 111111 sama dengan Sari) **Then** 401 `INVALID_CREDENTIALS`, `pin_failed_count` Dewi tetap 0; Joko (kasir A·KMG) di perangkat A·SNP → 403 `USER_NOT_IN_OUTLET` tanpa menambah hitungan; `GET /pos/staff` dengan token B·SNP hanya berisi Andi dan Dewi; `CoreIam.outletClock(B·SNP)` dalam `withTenant(A)` → `OUTLET_NOT_FOUND`, dalam `withTenant(B)` → `{timezone: 'Asia/Makassar', dayCutoff: '04:00'}`, A·SNP → `Asia/Jakarta`, `05:00` | `pin-login.tenant-outlet-isolation`, `outlet-clock.facade` |
| AC5 | **Given** layar `/pos/login` di Chrome Android (tablet) dan Safari iPad **When** kasir memilih nama lalu mengetuk 6 digit **Then** login otomatis setelah digit ke-6; salah PIN menampilkan sisa percobaan; terkunci menampilkan jam buka kunci (zona outlet); Playwright smoke lulus di profil `Galaxy Tab S4 landscape` dan `iPad (gen 7) landscape` | `e2e/pos-login.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/`)
| Endpoint | Request (Zod, strict) | Respons |
|---|---|---|
Semua path ditulis tanpa prefix; URL nyata = `API_PREFIX` (`'/api'`, `common/http.ts`) + path, mis. `GET /api/pos/staff`. `GET /health` di luar prefix.

| Endpoint | Request (Zod, strict) | Respons |
|---|---|---|
| `GET /pos/staff` · header `Authorization: Device <token>` atau `Bearer <accessToken>` | — | 200 `{ outlet: { code, name, timezone: 'Asia/Jakarta'\|'Asia/Makassar'\|'Asia/Jayapura' }, staff: [{ id: uuid, displayName }] }` — outlet perangkat (dari token) + hanya staf `status = active` yang **punya PIN** (`pin_hash` terisi) dan ditugaskan ke outlet itu atau semua outlet, urut nama · 401 `UNAUTHENTICATED` / `DEVICE_REVOKED` / `DEVICE_INVALID` · 500 `INTERNAL` bila outlet perangkat tidak ada (data rusak, gagal tertutup) |
| `POST /auth/pin` · header `Device` | `{ userId: uuid, pin: string /^\d{6}$/ }` | 200 `{ accessToken, expiresIn: 900, user: { id, displayName, roleCode, permissions: string[] } }` · 401 `INVALID_CREDENTIALS` `{attemptsLeft}` · 401 `UNAUTHENTICATED`/`DEVICE_REVOKED`/`DEVICE_INVALID` · 403 `USER_NOT_IN_OUTLET` · 423 `PIN_LOCKED` `{lockedUntil}` |

Galat memakai satu bentuk `{ code, message, details? }`; daftar tunggal kode + status = `ERROR_STATUS` di `packages/contracts/src/common/http.ts`
(dipakai semua story E1). Kode umum yang berlaku di **setiap** endpoint ber-auth, selain kode khusus endpoint:
| Kode | HTTP | Kapan |
|---|---|---|
| `UNAUTHENTICATED` | 401 | Header `Authorization` tidak ada, skema tidak diizinkan endpoint (mis. token perangkat ke endpoint khusus Bearer), atau access token tidak sah/kedaluwarsa → FE meminta PIN ulang |
| `NOT_FOUND` | 404 | Path tidak ada (mis. tanpa prefix `/api`) |
| `VALIDATION` | 400 | Body/query tidak lolos Zod, JSON rusak, media type salah |
| `INTERNAL` | 500 | Galat tak terduga; pesan asli hanya di log server, klien menerima pesan umum |
Facade publik `apps/api/src/modules/core-iam/index.ts`: `CoreIam.outletClock(tx, outletId) → { timezone, dayCutoff: 'HH:MM' }` (dipakai
CORE_SHIFT-001). Port `platform/auth`: `DeviceStatusPort.check(ctx, deviceId, ver) → 'active' | 'revoked' | 'stale'` (token DI),
diimplementasikan `core-device` (`DeviceStatusAdapter`: baca `status` + `token_version` dalam `withTenant`, tulis `last_seen_at` ≥60 dtk
sekali) dan didaftarkan di `core-device.module.ts`; AuthGuard gagal saat startup bila port belum terdaftar.

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.user | baca `pin_hash`; tulis atomik `pin_failed_count`, `pin_locked_until` | tenant |
| iam.user_outlet_role, role, role_permission | baca | tenant / outlet |
| device.device | baca `status`, `outlet_id`, `token_version`; tulis `last_seen_at` (≥60 dtk sekali) | outlet |
| platform.platform_setting | baca `auth.pin_*` | platform |
| platform.audit_log | tulis `auth.pin_locked` | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · **PR 1** (±350 baris non-test) | Kontrak (±50), AuthGuard + verifikasi token + `DeviceStatusPort` di `platform/auth` (keyring `kid`, ±70), `DeviceStatusAdapter` di core-device (±40), use case PinLogin + `GET /pos/staff` (argon2id, `UPDATE … RETURNING`, ±110), penerbit JWT (±30), `CoreIam.outletClock` (±20), seed mencetak token (±30), test AC1–4 | `packages/contracts/src/iam/`, `apps/api/src/platform/auth/`, `apps/api/src/modules/core-iam/` (termasuk `index.ts`), `apps/api/src/modules/core-device/` (`core-device.module.ts`, `infra/device-status.adapter.ts`), `apps/api/src/seed/` |
| FE · **PR 2** (±300 baris non-test) | Halaman dev `/pos/dev-device` (tempel token, simpan di IndexedDB, ±50), `/pos/login` (daftar staf + keypad PIN, ±180), MSW mock (±40), config Playwright `apps/staff/playwright.config.ts` (profil Android & iPad, ±30), smoke AC5 | `apps/staff/src/routes/pos/`, `apps/staff/src/features/auth/`, `apps/staff/src/mocks/`, `apps/staff/playwright.config.ts` |
| DevOps | Variabel keyring token (kunci aktif + `kid`) di `.env.example` + secret CI; job CI menjalankan Playwright dari config FE | `.env.example`, `.github/` |
PR BE dan PR FE terpisah (METODE §Prinsip 4); PR FE mulai dari kontrak PR 1 dengan MSW. Bila salah satu PR melewati ±400 baris, story dipecah.

**Di luar scope:** refresh token & `auth_session` (story berikut; E1 meminta PIN ulang saat 401), buka kunci oleh manager + blokir gagal beruntun + throttle perangkat (CORE_IAM-002),
tolak token staf nonaktif (CORE_IAM-003), PIN offline,
UI pairing & endpoint cabut perangkat, login backoffice email.

## Amandemen ADR-003 (rev. 2026-12-07) — Definition of Ready F1-OFF & G1-10
Aturan E1 di atas tetap berlaku sampai story yang membangun delta ini merge (pairing G1-3 untuk D1–D3, F1-OFF untuk D4–D5). AC3 tidak berubah:
perangkat `revoked` atau `ver` usang selalu 401, termasuk untuk sinkron.

| # | Delta | Aturan |
|---|---|---|
| D1 | Status `retiring` | `DeviceStatusPort.check` → `'active' \| 'retiring' \| 'revoked' \| 'stale'`. `retiring` (pensiun, `retiring_at` jam server): hanya `POST /auth/device-sync` dan `POST /pos/sync/*` diterima; endpoint lain → 401 `DEVICE_RETIRING`. Menjadi `revoked` (`revoke_reason=retired`) saat perangkat melapor `pending_offline_count` = 0 **dan** `attention_count` = 0, atau saat `retiring_at` + `outlet_device_settings.retire_drain_hours` (default 72 j) lewat — ditulis core-device pada pemeriksaan berikutnya, dan pemeriksaan memperlakukannya `revoked` sejak tenggat walau belum ditulis |
| D2 | Rotasi tanpa menaikkan `ver` | Token perangkat `exp` 90 hari (konstanta). `POST /auth/pin` sukses online dengan sisa umur token perangkat < 60 hari → respons menambah `deviceToken` (klaim sama, `ver` sama, `exp` baru); token lama tetap sah sampai `exp`, jadi antrean tidak macet. `token_version` **tidak** naik saat rotasi. Token kedaluwarsa → 401 `DEVICE_INVALID` → pairing ulang |
| D3 | Cabut "dicuri" | Satu transaksi core-device: `revoked` + `revoke_reason=stolen` + `token_version`+1, lalu `CoreIam.revokeDeviceSessions(tx, deviceId, { stolen: true })`: semua `auth_session` perangkat itu `revoked` (family dikunci terurut `family_id` sebelum dicabut, ERD `iam.auth_session` `0020`; cabut bersamaan dengan refresh → tanpa deadlock, tidak ada sesi hidup tersisa); staf yang punya `auth_session` `pos_pin` di perangkat itu dibuat dalam `auth.offline_pin_window_hours` terakhir (jam server) → `pin_reset_required = true` + audit `auth.pin_reset_required` per staf. Login PIN staf itu di perangkat mana pun → 423 `PIN_RESET_REQUIRED` sampai PIN direset (CORE_IAM-007); `GET /pos/staff` menampilkan `pinStatus: 'reset_required'` |
| D4 | Token sinkron | `POST /auth/device-sync` (header `Device`, perangkat `active`/`retiring`) → JWT 15 mnt `{scope: 'pos.sync', tid, oid, did, ver}` tanpa `sub`, hanya diterima `POST /pos/sync/{shift-open,order-cash,offline-log}` (endpoint lain → 403 `FORBIDDEN`). Setiap penukaran diaudit `auth.device_sync_token`; batas `outlet_device_settings.device_sync_max_per_hour` (default 30) per perangkat per jam, dihitung dari audit itu → 429 `RATE_LIMITED {retryAt}` |
| D5 | Laporan perangkat | `POST /device/heartbeat {appVersion, pendingOfflineCount, attentionCount}` (header `Device` atau Bearer, ≥ tiap 60 dtk saat online) menulis `app_version`, kedua hitungan, `counts_reported_at`, `last_seen_at` |

| # | Given / When / Then (test di story pembangun) | Test |
|---|---|---|
| B1 | **Given** A·SNP·K1 `retiring` **When** `GET /pos/catalog` → 401 `DEVICE_RETIRING`; `POST /auth/device-sync` → 200 **Then** pada `retiring_at` + 72 j + 1 dtk (jam palsu) device-sync → 401 `DEVICE_REVOKED`, status `revoked`; dengan `retire_drain_hours` 24 (non-default) tenggat 24 j; heartbeat `pending 0, attention 0` → `revoked` seketika | `device-status.retiring` |
| B2 | **Given** token K1 sisa 59 hari **When** login PIN online **Then** respons berisi `deviceToken` baru ber-`ver` sama, token lama tetap 200; sisa 61 hari → tanpa `deviceToken`; token lewat `exp` → 401 `DEVICE_INVALID` | `device-token.rotation` |
| B3 | **Given** Sari dan Rina login PIN di K1 < 24 j lalu, Bima 30 j lalu **When** K1 dicabut "dicuri" **Then** `token_version` +1, semua sesi K1 `revoked`, Sari & Rina `pin_reset_required` (2 audit), Bima tidak; device-sync K1 → 401; Sari login di K2 → 423 `PIN_RESET_REQUIRED`. **Isolasi tenant:** pencabutan K1 (A) tidak mengubah sesi/staf tenant B | `device-revoke.stolen` |
| B4 | **Given** token `pos.sync` K1 **When** `POST /pos/orders` atau `GET /pos/catalog` → 403; penukaran ke-31 dalam 1 jam → 429 + 31 audit (30 ok, 1 rejected). Token `pos.sync` B·SNP·K1 tidak bisa menulis ke outlet A (tenant hanya dari token) | `device-sync.scope`, `device-sync.rate-limit` |
