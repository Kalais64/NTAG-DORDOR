# CORE_IAM-005 — Login backoffice (akun global), pilih tenant, kunci akun, sesi backoffice
**Modul:** CORE_IAM + lapisan platform (`platform/account`, `platform/auth`) · **BP:** BP-01.S5; BR-01-9, BR-01-13 · **Backlog:** G1-2 (bagian 1/2)
· **Estimasi:** ≤1 hari agen · **Status:** Draft (review)
**Dependensi:** PLATFORM-004 (akun + keanggotaan), PLATFORM-005 (`auth_session`, rotasi), PLATFORM-011 (`audit.record`), CORE_IAM-003
(`UserStatusPort`); baru **Ready** setelah adendum ADR-002 (PM) menyetujui factory `forLogin` · **Dibutuhkan oleh:** CORE_IAM-006/007,
CORE_POS-005/006, CORE_CATALOG-002 (semua layar backoffice)
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `ERD.md` §3–5, `adr/0002-security-definer-functions.md`, `PLATFORM-005.md`.

**User story:** Sebagai Owner, saya masuk ke backoffice dari HP/tablet dengan email dan kata sandi, memilih brand bila punya lebih dari satu,
dan tetap masuk selama beberapa hari, sementara tebakan kata sandi berulang mengunci akun.

## Aturan
- **Akses `platform.account` hanya lewat fungsi `sys_fn`** (ADR-002 + Adendum 1; `search_path` terkunci, EXECUTE hanya `app`, hanya
  `platform/account/` yang memanggil, test sumber pola `MINT_ALLOWED`), masing-masing **satu statement autocommit** tanpa konteks tenant:
  `account_login_lookup(email) → {found, accountId, passwordHash, status, lockedUntil}` (hash perlu karena argon2id diverifikasi di API) ·
  `account_login_record(accountId, success) → {ok, code?, lockedUntil?, mustChangePassword, tokenVersion, memberships[]}` (satu `UPDATE … RETURNING`
  atomik; sukses ditolak bila akun terkunci saat itu) · `account_memberships(accountId)` · `account_auth_state(accountId) → {status, tokenVersion}`.
- **Urutan `POST /auth/login`:** email huruf kecil → lookup → tidak ada/`disabled` → verifikasi argon2id terhadap hash tiruan (waktu sama) → 401
  `INVALID_CREDENTIALS` (pesan sama, tanpa sisa percobaan) · `login_locked_until > now` → 423 `ACCOUNT_LOCKED {lockedUntil}` tanpa verifikasi ·
  argon2id · record. Gagal ke-`auth.password_max_attempts` (default 10) → kunci `auth.password_lock_minutes` (default 15), hitungan direset,
  audit `auth.password_locked` (`tenant_id` = UUID nol, pola CORE_IAM-004; `entity` = account). Kunci tidak diperpanjang oleh percobaan saat terkunci.
- **Hasil login:** `must_change_password` → 403 `PASSWORD_CHANGE_REQUIRED {changeTicket}` tanpa token (tiket 10 mnt, dipakai CORE_IAM-006) ·
  0 keanggotaan `active` → 403 `NO_ACTIVE_MEMBERSHIP` · 1 → sesi langsung · >1 → 200 `{next: 'select_tenant', loginTicket, tenants}` (tiket 5 mnt);
  `POST /auth/select-tenant` memeriksa ulang keanggotaan lewat `account_memberships` dan `tokenVersion` tiket. Tenant `suspended` tetap boleh
  masuk (backoffice hanya-baca, BR-01-13, ditegakkan per endpoint tulis).
- **Konteks tenant:** factory `forLogin(membership)` di `platform/auth` membangun `TenantContext` hanya dari keluaran `account_memberships`/
  `account_login_record` (masuk `MINT_ALLOWED`); tenant tidak pernah dari body tanpa verifikasi keanggotaan server (BR-01-9). Sebelum sesi
  terbit, `iam.user` keanggotaan itu dibaca dalam `withTenant(forLogin)` dan harus `active`; staf nonaktif = bukan keanggotaan aktif.
- **Token:** access JWT 15 mnt `{kind: 'backoffice', sub: userId, tid, aid}` tanpa `oid`/`did`; AuthGuard memanggil `UserStatusPort` (aktif
  saja, tanpa outlet). Izin outlet dicek per endpoint lewat `CoreIam.hasPermission(tx, userId, outletId, perm)`. Refresh token = JWT bertanda
  tangan `{typ: 'refresh', kind: 'backoffice', tid, sid}` + `jti` acak 32 byte; server menyimpan SHA-256 seluruh token (`auth_session`
  `kind=backoffice`, `account_id`, `account_token_version`). Rotasi, masa tenggang sekali pakai, deteksi pakai ulang, commit-dulu-baru-401 =
  PLATFORM-005; masa diam `auth.backoffice_refresh_idle_hours` (168), umur maks `auth.backoffice_session_max_hours` (720). Refresh juga
  memanggil `account_auth_state`: akun `disabled` atau `tokenVersion` berubah (ganti/reset sandi) → family `revoked`, 401.
- Audit tenant `auth.backoffice_login` (aktor user) saat sesi terbit. Token backoffice ditolak endpoint POS (`kind` ≠ `pos_pin`) dan sebaliknya.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** akun `rina@kota.id` (fixture) anggota aktif A → user Rina **When** `POST /auth/login {email: 'Rina@Kota.id', password}` **Then** 200 access token (`kind=backoffice, sub=Rina, tid=A`, +15 mnt) + refresh token, audit `auth.backoffice_login`; `GET /bo/me` → tenant A, outlet SNP & KMG + izin per outlet. Sandi salah, email tak dikenal, akun `disabled` → 401 body identik; email tak dikenal tetap memanggil argon2id (spy) | `bo-login.success`, `bo-login.enumeration` |
| AC2 | **Given** `auth.password_max_attempts=3`, `auth.password_lock_minutes=5` (non-default) **When** 3× salah **Then** 401, 401, 423 `ACCOUNT_LOCKED {lockedUntil=t+5m}`; sandi benar pada t+4m59s → 423, pada t+5m → 200; 5 percobaan salah paralel → kunci tepat sekali, 1 audit `auth.password_locked` ber-UUID nol yang tidak terlihat `withTenant(A)` | `bo-login.lockout` (jam palsu) |
| AC3 | **Given** akun `must_change_password` **Then** 403 `PASSWORD_CHANGE_REQUIRED` tanpa token; tiket dipakai sebagai Bearer `/bo/me` → 401. **Given** akun anggota A dan C **When** login **Then** `select_tenant` [A, C]; pilih C → token `tid=C`; pilih B (bukan anggota) → 403 `NOT_A_MEMBER`; keanggotaan C dicabut sebelum memilih → 403; tiket > 5 mnt → 401; tanpa keanggotaan aktif → 403 `NO_ACTIVE_MEMBERSHIP` | `bo-login.must-change`, `bo-login.select-tenant` |
| AC4 | **Isolasi & sesi.** **Given** sesi Rina di A **When** `POST /auth/refresh` (tanpa header `Device`) **Then** rotasi + pakai ulang sesuai PLATFORM-005; masa diam 1 j (non-default) → refresh pada 1 j + 1 dtk → 401; `account.token_version` dinaikkan → 401, family `revoked` (cek dari koneksi lain). Token A ke `/bo/me` hanya data A; `withTenant(A)` tidak melihat `auth_session` C; token backoffice ke `POST /pos/orders` → 401, token PIN ke `/bo/me` → 401. Fungsi `account_*`: pemilik `sys_fn`, EXECUTE hanya `app`, dipanggil hanya dari `platform/account/` | `bo-session.refresh`, `bo-session.tenant-isolation`, `rls-catalog.int.test.ts`, `tenant-context-sources.test.ts` |
| AC5 | **Given** `/backoffice/login` di Chrome Android (tablet + HP) dan Safari iPad **When** login sukses **Then** masuk shell backoffice (nama brand, pemilih outlet, Keluar) dengan halaman awal kosong "Dasbor hari ini"; terkunci → "Akun dikunci sampai HH:MM"; >1 brand → daftar pilih; 401 saat refresh → kembali ke login. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-login.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/backoffice.ts`, `common/http.ts`)
| Endpoint | Request (Zod strict) | Respons |
|---|---|---|
| `POST /auth/login` | `{ email: email ≤254, password: string 1–128 }` | 200 `{ next: 'session', accessToken, expiresIn: 900, refreshToken, refreshExpiresAt }` \| `{ next: 'select_tenant', loginTicket, tenants: [{ tenantId, name }] }` · 401 `INVALID_CREDENTIALS` · 403 `PASSWORD_CHANGE_REQUIRED {changeTicket}` / `NO_ACTIVE_MEMBERSHIP` · 423 `ACCOUNT_LOCKED {lockedUntil}` |
| `POST /auth/select-tenant` | `{ loginTicket, tenantId: uuid }` | 200 sesi · 401 tiket tidak sah · 403 `NOT_A_MEMBER` |
| `POST /auth/refresh`, `POST /auth/logout` (tanpa `Device`) | `{ refreshToken }` | PLATFORM-005 |
| `GET /bo/me` · Bearer backoffice | — | `{ user: {id, displayName}, account: {email}, tenant: {id, name, status}, outlets: [{ id, code, name, status, roleCode, permissions: string[] }] }` |
`ERROR_STATUS` tambah: `ACCOUNT_LOCKED` 423, `PASSWORD_CHANGE_REQUIRED` 403, `NO_ACTIVE_MEMBERSHIP` 403, `NOT_A_MEMBER` 403. Tanpa event outbox.

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.account (+`failed_login_count`, `login_locked_until`, `token_version`, `password_changed_at`) | lewat 4 fungsi `sys_fn` + policy/GRANT kolom sempit | platform |
| platform.user_tenant_membership, tenant | baca lewat fungsi | tenant / platform |
| iam.auth_session (+`account_id`, `account_token_version`, `kind=backoffice`) | tulis | tenant |
| iam.user, user_outlet_role, role_permission, outlet | baca (`/bo/me`) | tenant |
| platform.platform_setting (5 kunci `auth.password_*`/`auth.backoffice_*`, baris default di migrasi), audit_log | baca / tulis | platform / tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±380 baris non-test) | Migrasi kolom + 4 fungsi + policy/GRANT + setelan (±130), `forLogin` (±20), use case login/select + record (±90), refresh backoffice di `SessionService` (±40), AuthGuard `kind` + `/bo/me` (±50), kontrak (±50), test AC1–4 | `apps/api/drizzle/`, `apps/api/src/platform/{account,auth,tenancy}/`, `apps/api/src/modules/core-iam/`, `packages/contracts/src/{iam,common}/` |
| FE · PR 2 (±300 baris non-test) | `/backoffice/login`, pilih brand, shell + guard + pemilih outlet, klien sesi (access di memori, refresh di IndexedDB, single-flight), MSW, smoke AC5 | `apps/staff/src/routes/backoffice/`, `apps/staff/src/features/backoffice-auth/`, `apps/staff/src/mocks/`, `apps/staff/e2e/` |
| DevOps (±15 baris) | Aturan rate limiting Cloudflare (paket gratis: 1 aturan, periode 10 dtk) untuk `/api/auth/login` + `/api/auth/select-tenant` per IP; runbook | `infra/home-server/README.md` |
| QA | Enumerasi email (waktu respons), brute force paralel, tiket dipakai ulang/kedaluwarsa, pilih tenant bukan anggota, token lintas `kind` | `tests/security/` |

**Di luar scope:** ganti kata sandi + kebijakan sandi (CORE_IAM-006), lupa sandi via email (pasca-pilot; Fase 1 lewat operator CORE_IAM-008),
MFA, undang akun backoffice untuk staf, dasbor (F1-REP-1).
