# CORE_IAM-005 — Login backoffice (akun global), pilih tenant, kunci akun, sesi backoffice
**Modul:** CORE_IAM + lapisan platform (`platform/account`, `platform/auth`) · **BP:** BP-01.S5; BR-01-9, BR-01-13 · **Backlog:** G1-2a
· **Estimasi:** ≤1 hari agen · **Status:** Draft (review)
**Dependensi:** PLATFORM-004 (akun + keanggotaan), PLATFORM-005 (`auth_session`, rotasi), PLATFORM-011 (`audit.record`), CORE_IAM-003
(`UserStatusPort`); ADR-002 Adendum 3 + **Amandemen 1** (diterima 2026-12-08) · **Dibutuhkan oleh:** CORE_IAM-006/007/008/009/010,
CORE_POS-005/006, CORE_SHIFT-002, CORE_CATALOG-002 (semua layar backoffice; route berizin menunggu CORE_IAM-010)
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `ERD.md` §3–5, `adr/0002-security-definer-functions.md` (Adendum 3 + Amandemen 1), `PLATFORM-005.md`.

**User story:** Sebagai Owner, saya masuk ke backoffice dari HP/tablet dengan email dan kata sandi, memilih brand bila punya lebih dari satu,
dan tetap masuk selama beberapa hari, sementara tebakan kata sandi berulang mengunci akun.

## Aturan
- **Akses `platform.account` dan `platform.account_login_grant` hanya lewat fungsi `sys_fn`** (Adendum 3 butir 5–7, 9; `search_path` terkunci,
  EXECUTE hanya `app`, pemanggil hanya `platform/account/`), masing-masing **satu statement autocommit** tanpa konteks tenant:
  `account_login_lookup(email) → {ok, challengeId?, passwordHash?}` — hash + challenge (sekali pakai, 60 dtk) **hanya** untuk akun `active` yang
  tidak terkunci, dan `failed_login_count` dinaikkan **sebelum** hash keluar (hitungan pesimis); email tak dikenal, `disabled`, atau terkunci →
  `{ok:false}` tanpa menaikkan hitungan · `account_login_record(challengeId, success) → {ok, mustChangePassword, tokenVersion, memberships[],
  ticketJti?}` — akun diambil dari challenge yang dikonsumsi atomik, bukan dari argumen; challenge tak sah/terpakai/kedaluwarsa → `{ok:false}` ·
  `account_ticket_redeem(jti, aid, tokenVersion, next) → {ok, tokenVersion, memberships[], email, nextJti?}` (Am. 1 butir 2: tiket sekali
  pakai; `tokenVersion` dari tiket bertanda tangan dibandingkan DB dengan `account.token_version`; `nextJti` = tiket pengganti untuk 422 ganti
  sandi wajib, CORE_IAM-006, **hanya ditulis bila `next=true`**, dengan `expires_at` **sama dengan tiket asal** — rantai tiket tidak pernah
  memperpanjang batas 5 mnt sejak login) · `account_auth_state(accountId) → {status, tokenVersion, email}` (refresh, ganti sandi sukarela).
  `email` hanya dikembalikan untuk akun yang sudah terbukti (tiket sah atau Bearer backoffice), tidak pernah dari `lookup`, dan tidak pernah
  dicatat mentah di log (log memakai HMAC). Tidak ada fungsi yang mengembalikan keanggotaan dari `accountId` mentah. `reason` internal
  (`unknown`/`bad_password`/`locked`/`disabled`) dari `lookup`/`record` hanya untuk log, tidak pernah ke respons. Id grant (challenge/tiket)
  = `gen_random_uuid()` (UUID v4, 122 bit acak).
- **Urutan `POST /auth/login`:** email di-trim + huruf kecil, sandi dinormalisasi NFC (CORE_IAM-006) → lookup → `ok:false` → argon2id terhadap
  hash tiruan (waktu setara) → **401 `LOGIN_FAILED`** · argon2id → record. Sukses me-reset hitungan. Gagal: bila hitungan mencapai
  `auth.password_max_attempts` (default 10, rentang 5–100, Katalog setelan ERD) → `login_locked_until` = now + `auth.password_lock_minutes`
  (default 15), hitungan direset, audit `auth.password_locked` (`tenant_id` UUID nol, `entity` = account) — kunci + audit hanya oleh UPDATE yang
  benar-benar mengisi kunci, jadi percobaan paralel mengunci tepat sekali. Percobaan saat terkunci tidak memperpanjang kunci.
- **Respons seragam (Adendum 3 butir 8, Am. 1 butir 3):** email tak dikenal, sandi salah, akun terkunci, akun `disabled` → semua 401
  `LOGIN_FAILED`, body + status identik **tanpa `details`**, hash tiruan dipanggil, pesan "Email atau kata sandi salah. Setelah beberapa kali
  gagal, akun dikunci sementara." **Tanpa 423.** Akun Owner yang terkunci dipulihkan menunggu kunci habis atau lewat operator (CORE_IAM-008).
  `INVALID_CREDENTIALS` tetap milik login PIN (`details {attemptsLeft}`); satu kode galat = satu bentuk `details`.
- **Log aplikasi (butir 7c):** setiap gagal login → satu baris log `auth.login_failed` berisi IP, `HMAC-SHA256(email ternormalisasi,
  LOGIN_LOG_HMAC_KEY)`, alasan internal (`unknown`/`bad_password`/`locked`/`disabled`/`bad_challenge`), id permintaan; tanpa email mentah, sandi, atau hash.
- **Hasil login:** `mustChangePassword` → 403 `PASSWORD_CHANGE_REQUIRED {changeTicket}` tanpa token · 0 keanggotaan `active` → 403
  `NO_ACTIVE_MEMBERSHIP` · 1 → sesi langsung · >1 → 200 `{next: 'select_tenant', tenants: [{tenantId, name, loginTicket}]}` (Am. 1 butir 1).
  Tiket = JWT 5 mnt `{typ: 'login_ticket', aid, tokenVersion, jti, tid?}`: `changeTicket` tanpa `tid`; `loginTicket` satu per brand, `tid` hanya
  dari keanggotaan keluaran `record` (bukti DB); semua tiket satu login berbagi **satu `jti`** (`ticketJti`) sekali pakai, jadi menukar satu
  membatalkan yang lain; tiket ditolak sebagai Bearer di endpoint mana pun. `POST /auth/select-tenant {loginTicket}` **tanpa `tenantId` di body**
  (Zod strict; tenant tidak pernah dari input pengguna, QA-E3-02) → `account_ticket_redeem(…, next=false)` (tiket terkonsumsi walau hasilnya
  403) → cek ulang keanggotaan `active` + tenant tidak `closed` pada `tid` → gagal **403 `NOT_A_MEMBER`**. Tenant `suspended` tetap boleh masuk
  (backoffice hanya-baca, BR-01-13, per endpoint tulis).
- **Konteks tenant:** `forLogin(account: AuthenticatedAccount, tid)` di `platform/auth` (masuk `MINT_ALLOWED`; `tid` dari tiket terverifikasi
  atau satu-satunya keanggotaan); `AuthenticatedAccount` tipe bermerek yang konstruktornya hanya di parser `platform/account` atas keluaran
  `record(…, true)` atau `ticket_redeem`. Dalam `withTenant(forLogin)`: baca `iam.user` keanggotaan itu (harus `active`; staf nonaktif = bukan
  keanggotaan aktif), tulis `auth_session`, audit `auth.backoffice_login`.
- **Token:** access JWT 15 mnt `{kind: 'backoffice', sub: userId, tid, aid}` tanpa `oid`/`did`; AuthGuard memanggil `UserStatusPort` (aktif
  saja, tanpa outlet). **Route backoffice ber-`@RequiresPermission` → 403 fail-closed** sampai pola izin per outlet CORE_IAM-010 (G1-5a) merge
  (Am. 1 butir 4), tidak pernah lolos tanpa cek; `/bo/me` tidak berizin (data diri sendiri). Refresh token = JWT bertanda tangan
  `{typ: 'refresh', kind: 'backoffice', tid, sid, aid}` + `jti` acak 32 byte; server menyimpan SHA-256 seluruh token (`auth_session`
  `kind=backoffice`, `device_id` kosong, `account_id`, `account_token_version`). Rotasi, masa tenggang sekali pakai, deteksi pakai ulang,
  commit-dulu-baru-401, kunci family terurut = PLATFORM-005 + ERD `iam.auth_session`; masa diam `auth.backoffice_refresh_idle_hours` (168), umur
  maks `auth.backoffice_session_max_hours` (720). Refresh juga memanggil `account_auth_state`: akun `disabled` atau `tokenVersion` berubah →
  family `revoked`, 401; `aid` ≠ `auth_session.account_id` → 401.
- Token backoffice ditolak endpoint POS (`kind` ≠ `pos_pin`) dan sebaliknya.
- **Syarat untuk story pencabutan keanggotaan (belum ditulis):** mencabut keanggotaan wajib menaikkan `account.token_version` atau menonaktifkan
  `iam.user` di tenant itu dalam transaksi yang sama, agar sesi backoffice berakhir pada refresh berikutnya (≤15 mnt).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** akun `rina@kota.id` (fixture) anggota aktif A → user Rina **When** `POST /auth/login {email: ' Rina@Kota.id', password}` **Then** 200 access token (`kind=backoffice, sub=Rina, tid=A, aid`, +15 mnt) + refresh token, audit `auth.backoffice_login`, `failed_login_count` 0; `GET /bo/me` → tenant A, outlet SNP & KMG + izin per outlet. Sandi salah, email tak dikenal, akun `disabled`, akun terkunci → 401 `LOGIN_FAILED` dengan status + body identik (byte sama, tanpa `details`, tidak pernah 423); keempatnya memanggil argon2id (spy); log `auth.login_failed` memuat HMAC email, IP, dan alasan internal, tidak memuat email mentah/sandi | `bo-login.success`, `bo-login.enumeration` |
| AC2 | **Given** `auth.password_max_attempts=5` (batas bawah rentang 5–100; default 10), `auth.password_lock_minutes=5` (non-default) **When** 5× salah **Then** 401 ×5, `login_locked_until` ≈ now + 5 mnt (±2 dtk, dibaca lewat koneksi admin harness test — `platform.account` tidak punya policy untuk `migrator`), 1 audit `auth.password_locked` ber-UUID nol: `app` dengan `set_config('app.tenant_id', …)` UUID nol dalam 3 ejaan (huruf kecil, huruf besar, `{…}`) membaca 0 baris dan INSERT-nya ditolak, `migrator` membacanya lewat policy sentinel, `sys_fn` tidak bisa INSERT action di luar daftar (Adendum 3 butir 2d); sandi benar saat terkunci → 401 dan `login_locked_until` tidak berubah. Nilai setelan 3 (di luar rentang) → dipakai default 10. Waktu tanpa jam palsu: test mengisi `login_locked_until` langsung lewat koneksi admin harness test — now + 1 dtk → sandi benar 401; now − 1 dtk → 200. 5 percobaan salah paralel dari hitungan 0 → kunci tepat sekali, 1 audit | `bo-login.lockout` |
| AC3 | **Bukti `success` diikat DB.** `record` dengan challenge tak dikenal / sudah dikonsumsi / > 60 dtk → `{ok:false}` tanpa keanggotaan; `lookup` lalu tanpa `record` → hitungan tetap +1. **Given** akun `must_change_password` **Then** 403 `PASSWORD_CHANGE_REQUIRED` tanpa token; tiket sebagai Bearer `/bo/me` → 401. **Given** akun anggota A dan C **When** login **Then** `tenants` [A, C] masing-masing dengan `loginTicket` (`tid` berbeda, `jti` sama); tukar tiket C → token `tid=C`; tiket C lagi atau tiket A sesudahnya → 401 (`jti` bersama terkonsumsi); `tid` diubah / tanda tangan palsu → 401; body berisi `tenantId` → 400; keanggotaan C dicabut atau tenant C `closed` sebelum menukar → 403 `NOT_A_MEMBER` dan tiket terkonsumsi; tiket > 5 mnt atau `token_version` naik → 401; redeem `next=false` tidak menulis baris tiket pengganti; `email` tidak pernah ada di keluaran `lookup`/`record` dan tidak muncul mentah di log (spy logger); tanpa keanggotaan aktif → 403 `NO_ACTIVE_MEMBERSHIP` | `bo-login.grant`, `bo-login.must-change`, `bo-login.select-tenant` |
| AC4 | **Isolasi & sesi.** **Given** sesi Rina di A **When** `POST /auth/refresh` (tanpa header `Device`) **Then** rotasi + pakai ulang sesuai PLATFORM-005; masa diam 1 j (non-default) → refresh pada 1 j + 1 dtk → 401; `account.token_version` dinaikkan → 401, family `revoked` (cek dari koneksi lain); refresh dengan `aid` ≠ `account_id` sesi → 401. `UPDATE auth_session SET account_id/account_token_version` → ditolak trigger; INSERT `backoffice` ber-`device_id` → ditolak CHECK. Token A ke `/bo/me` hanya data A; `withTenant(A)` tidak melihat `auth_session` C; token backoffice ke `POST /pos/orders` → 401, token PIN ke `/bo/me` → 401. Route uji backoffice ber-`@RequiresPermission` → 403 walau Owner; test pemindai metadata route gagal bila ada route backoffice berizin tanpa penanganan pola CORE_IAM-010. Fungsi `account_*`: pemilik `sys_fn`, EXECUTE hanya `app`, dipanggil hanya dari `platform/account/`; konstruktor `AuthenticatedAccount` hanya di `platform/account/` | `bo-session.refresh`, `bo-session.tenant-isolation`, `bo-permission.fail-closed`, `rls-catalog.int.test.ts`, `tenant-context-sources.test.ts` |
| AC5 | **Given** `/backoffice/login` di Chrome Android (tablet + HP) dan Safari iPad **When** login sukses **Then** masuk shell backoffice (nama brand, pemilih outlet, Keluar) dengan halaman awal kosong "Dasbor hari ini"; 401 → satu pesan seragam (tanpa info kunci/sisa percobaan); >1 brand → daftar pilih (tiap baris mengirim tiketnya sendiri); 401 saat refresh → kembali ke login. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-login.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/backoffice.ts`, `common/http.ts`)
| Endpoint | Request (Zod strict) | Respons |
|---|---|---|
| `POST /auth/login` | `{ email: email ≤254, password: string 1–128 }` | 200 `{ next: 'session', accessToken, expiresIn: 900, refreshToken, refreshExpiresAt }` \| `{ next: 'select_tenant', tenants: [{ tenantId, name, loginTicket }] }` · 401 `LOGIN_FAILED` (tanpa `details`) · 403 `PASSWORD_CHANGE_REQUIRED {changeTicket}` / `NO_ACTIVE_MEMBERSHIP` |
| `POST /auth/select-tenant` | `{ loginTicket }` | 200 sesi · 401 tiket tidak sah/terpakai · 403 `NOT_A_MEMBER` |
| `POST /auth/refresh`, `POST /auth/logout` (tanpa `Device`) | `{ refreshToken }` | PLATFORM-005 |
| `GET /bo/me` · Bearer backoffice | — | `{ user: {id, displayName}, account: {email}, tenant: {id, name, status}, outlets: [{ id, code, name, status, roleCode, permissions: string[] }] }` |
`ERROR_STATUS` tambah: `LOGIN_FAILED` 401, `PASSWORD_CHANGE_REQUIRED` 403, `NO_ACTIVE_MEMBERSHIP` 403, `NOT_A_MEMBER` 403. Tanpa event outbox.

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.account (+`failed_login_count`, `login_locked_until`, `token_version`, `password_changed_at`) | lewat fungsi `sys_fn` + policy/GRANT kolom sempit | platform |
| platform.account_login_grant (baru: challenge/tiket sekali pakai, id `gen_random_uuid`; tanpa `tenant_id`, allowlist K11; `app` tanpa GRANT) | tulis/konsumsi lewat fungsi | platform |
| platform.user_tenant_membership, tenant | baca lewat fungsi | tenant / platform |
| iam.auth_session (+`account_id`, `account_token_version`; CHECK + trigger kolom-tak-berubah ERD §4) | tulis | tenant |
| iam.user, user_outlet_role, role_permission, outlet | baca (`/bo/me`) | tenant |
| platform.platform_setting (4 kunci `auth.password_*`/`auth.backoffice_*`, baris default di migrasi), audit_log | baca / tulis | platform / tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±420 baris non-test) | Migrasi kolom + `account_login_grant` + 4 fungsi + policy/GRANT + setelan + CHECK/trigger `auth_session` (±150), `AuthenticatedAccount` + `forLogin` (±25), use case login/select + tiket per brand + log gagal (±95), refresh backoffice di `SessionService` (±40), AuthGuard `kind` + `/bo/me` + 403 fail-closed route berizin + test pemindai metadata (±65), kontrak (±45), test AC1–4 | `apps/api/drizzle/`, `apps/api/src/platform/{account,auth,tenancy}/`, `apps/api/src/modules/core-iam/`, `packages/contracts/src/{iam,common}/` |
| FE · PR 2 (±300 baris non-test) | `/backoffice/login`, pilih brand, shell + guard + pemilih outlet, klien sesi (access di memori, refresh di IndexedDB, single-flight), MSW, smoke AC5 | `apps/staff/src/routes/backoffice/`, `apps/staff/src/features/backoffice-auth/`, `apps/staff/src/mocks/`, `apps/staff/e2e/` |
| DevOps (±20 baris) | Aturan rate limiting Cloudflare (paket gratis: 1 aturan, periode 10 dtk) untuk `/api/auth/login` + `/api/auth/select-tenant` per IP; rahasia `LOGIN_LOG_HMAC_KEY` di `.env.example` + runbook | `infra/home-server/README.md`, `.env.example` |
| QA | Enumerasi email (waktu, status & isi respons, termasuk akun terkunci/nonaktif), brute force paralel, challenge/tiket dipakai ulang/kedaluwarsa/dipalsukan, `record(true)` tanpa `lookup`, `tid` tiket diubah / `tenantId` di body / tiket brand lain setelah satu ditukar, token lintas `kind`, route backoffice berizin lolos tanpa cek, email mentah di log | `tests/security/` |

**Di luar scope:** ganti kata sandi + kebijakan sandi (CORE_IAM-006), izin per outlet backoffice (CORE_IAM-010), lupa sandi via email
(pasca-pilot; Fase 1 lewat operator CORE_IAM-008), MFA, undang akun backoffice untuk staf, pencabutan keanggotaan, dasbor (F1-REP-1),
pembersihan `account_login_grant` kedaluwarsa (job F1-PLT-8).
