# PLATFORM-005 — Refresh token berotasi + deteksi pakai ulang (sesi PIN POS)
**Modul:** lapisan platform (`platform/auth`) + CORE_IAM (`iam.auth_session`) · **BP:** BP-03.S1; BR-01-9, BR-01-11 · **Backlog:** F1-PLT-1
· **Estimasi:** ≤1 hari agen · **Status:** Approved (#17)
**Dependensi:** CORE_IAM-001 (token, AuthGuard), CORE_IAM-003 (`UserStatusPort`), PLATFORM-011 (`audit.record`; action `auth.refresh_reuse` didaftarkan di sini) · **Dibutuhkan oleh:** PLATFORM-008 (SSE sambung ulang), G1-2 (sesi backoffice)
**Konteks (≤5):** `CLAUDE.md`, `ARCHITECTURE.md` §5, `ERD.md` §3–5, `CORE_IAM-001.md`, `CORE_IAM-003.md`.

**User story:** Sebagai kasir, saya login PIN sekali di awal shift dan tetap masuk selama tablet dipakai, tanpa diminta PIN tiap 15 menit,
sementara refresh token yang dicuri atau dipakai ulang langsung mematikan sesi.

## Aturan
- `POST /auth/pin` (CORE_IAM-001) kini juga menerbitkan refresh token: 32 byte `crypto.randomBytes`, base64url, **opaque**. Server hanya
  menyimpan SHA-256-nya (`refresh_token_hash`, unik). Satu login = satu `family_id`; setiap token satu baris `iam.auth_session`.
- `POST /auth/refresh` wajib header `Device` (token perangkat yang sama dengan saat login); tenant/outlet dari token perangkat itu, bukan body.
  Sesi `kind = pos_pin` terikat `device_id`: perangkat lain, perangkat dicabut, atau `ver` usang → 401, refresh token tidak dipakai.
- **Rotasi:** token `active` yang sah → `UPDATE … SET status = rotated, rotated_at = now WHERE id = ? AND status = active RETURNING`
  (atomik), baris baru `active` di family yang sama, access token 15 mnt baru (klaim disalin dari token perangkat terkini).
- **Masa tenggang sekali pakai:** token `rotated` dalam `auth.refresh_reuse_grace_seconds` (default 30 dtk, rentang 0–60, setelan platform;
  Okta [1]) → dianggap kirim ulang jaringan: `UPDATE … SET grace_used = true WHERE id = ? AND status = rotated AND NOT grace_used RETURNING`
  (atomik), lalu terbit token saudara di family yang sama. Satu token `rotated` memberi pengganti **paling banyak satu kali**.
- **Pakai ulang:** token `rotated` di luar masa tenggang, **atau** pemakaian kedua dalam masa tenggang (`grace_used` sudah true / UPDATE 0
  baris) → **seluruh family `revoked`**, audit `auth.refresh_reuse` (aktor = perangkat pengirim `device_id`; entity = `iam.user` pemilik sesi), 401 `UNAUTHENTICATED`.
- **Commit dulu, baru 401:** use case mengembalikan hasil `{ kind: 'reuse_detected' }` (bukan `throw`), sehingga transaksi `withTenant` yang
  mencabut family + menulis audit **di-commit lebih dulu**; controller baru membalas 401 sesudahnya. `throw` di dalam callback `withTenant`
  dilarang untuk jalur ini (rollback membatalkan pencabutan). Pola yang sama untuk pencabutan karena staf nonaktif.
- **Kedaluwarsa:** `expires_at` = rotasi terakhir + `auth.pos_refresh_idle_hours` (default 4 jam, rentang 1–12); `family_expires_at` =
  login + `auth.pos_session_max_hours` (default 16 jam, rentang 8–24), tidak pernah diperpanjang. Kasir login PIN ulang minimal sekali sehari.
  `expired` tidak ditulis: berlaku saat salah satu waktu lewat.
- Saat refresh, `UserStatusPort` (CORE_IAM-003) dicek: staf nonaktif/dicabut dari outlet → family `revoked`, 401.
- `POST /auth/logout` (tombol Kunci) → family `revoked`; idempoten (token tak dikenal tetap 204).
- Klien menyimpan refresh token di IndexedDB bersama token perangkat; refresh *single-flight* (satu permintaan walau banyak 401 bersamaan),
  proaktif ±1 mnt sebelum `exp`. Refresh gagal → `/pos/login` dengan keranjang utuh (CORE_POS-003 AC4).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** Sari login PIN di A·SNP·K1 **When** `POST /auth/refresh` dengan token K1 **Then** 200 access token baru (`sub=Sari, tid=A, oid=SNP, did=K1`, `exp` +15 mnt) + refresh token baru; baris lama `rotated`, baris baru `active`, `family_id` sama; DB tidak menyimpan token mentah | `refresh.rotate` |
| AC2 | **Given** token R1 sudah dirotasi ke R2 **When** R1 dipakai lagi 10 dtk kemudian **Then** 200 (token saudara R3), `grace_used = true`. **Given** family lain, S1 dirotasi ke S2 **When** S1 dipakai 31 dtk kemudian (jam palsu) **Then** 401, semua baris family `revoked`, S2 ikut ditolak, 1 audit `auth.refresh_reuse`. Dua refresh paralel dengan R2 → tepat satu rotasi, yang lain masuk jalur tenggang | `refresh.reuse-detection`, `refresh.concurrency` |
| AC2b | **Tenggang sekali.** **Given** R1 dirotasi ke R2 lalu R1 sudah memakai tenggang (200, R3) **When** R1 dipakai lagi 8 dtk kemudian (masih <30 dtk) **Then** 401, R2 dan R3 `revoked`, 1 audit `auth.refresh_reuse`. Tiga refresh paralel dengan R1 dalam masa tenggang → tepat satu 200, sisanya 401 dan family dicabut | `refresh.grace-once` |
| AC2c | **Commit sebelum 401.** **Given** pakai ulang terdeteksi **When** klien menerima 401 **Then** dari koneksi DB lain family sudah `revoked` dan audit `auth.refresh_reuse` sudah ada (tidak ikut rollback); diuji perilaku saja (cek dari koneksi lain setelah 401), tanpa test sumber | `refresh.reuse-commit` |
| AC3 | **Given** refresh token Sari dari K1 **When** dipakai dengan token perangkat K2 (outlet sama), K1 `revoked`, atau Sari `disabled` **Then** 401 dan family `revoked` (kasus Sari nonaktif); **Given** `auth.pos_session_max_hours=8` (non-default) **When** refresh pada jam ke-8 + 1 dtk **Then** 401 walau `expires_at` belum lewat | `refresh.binding`, `refresh.expiry` |
| AC4 | **Isolasi tenant.** **Given** refresh token milik Dewi (tenant B) **When** dikirim dengan token perangkat A·SNP·K1 **Then** 401 (RLS `withTenant(A)` tidak menemukan hash), baris B tidak berubah; `withTenant(A)` tidak melihat `auth_session` B | `refresh.tenant-isolation` |
| AC5 | **Given** POS di Chrome Android dan Safari iPad, keranjang berisi 2 item **When** access token kedaluwarsa lalu kasir menambah item **Then** satu refresh berjalan diam-diam dan aksi berhasil tanpa layar PIN; ketuk Kunci → logout lalu `/pos/login`; refresh ditolak → `/pos/login` dengan keranjang utuh. Smoke di profil `Galaxy Tab S4 landscape` + `iPad (gen 7) landscape` | `e2e/pos-session-refresh.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/`)
| Endpoint | Request (Zod strict) | Respons |
|---|---|---|
| `POST /auth/pin` (tambahan) | tetap | 200 + `refreshToken: string`, `refreshExpiresAt: datetime` |
| `POST /auth/refresh` · header `Device` | `{ refreshToken: string(43) }` | 200 `{ accessToken, expiresIn: 900, refreshToken, refreshExpiresAt }` · 401 `UNAUTHENTICATED`/`DEVICE_REVOKED`/`DEVICE_INVALID` |
| `POST /auth/logout` · header `Device` | `{ refreshToken }` | 204 |
Tidak ada event outbox. Kode galat lama saja (alasan rinci hanya di log).

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.auth_session (baru: migrasi + RLS + GRANT `app` SELECT/INSERT/UPDATE, tanpa DELETE; `grace_used` bool default false) | tulis | tenant |
| platform.platform_setting (`auth.pos_refresh_idle_hours`, `auth.pos_session_max_hours`, `auth.refresh_reuse_grace_seconds`; baris default di migrasi) | baca | platform |
| platform.audit_log (`auth.refresh_reuse`, lewat `audit.record`) | tulis | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±310 baris non-test) | Kontrak (±40), migrasi `auth_session` + setelan (±50), `SessionService` terbit/rotasi/tenggang sekali/revoke + hasil `reuse_detected` (±150), controller refresh/logout + ubah `/auth/pin` (±50), setelan (±20), test AC1–4 (+2b, 2c) | `packages/contracts/src/iam/`, `apps/api/drizzle/`, `apps/api/src/platform/auth/`, `apps/api/src/modules/core-iam/` |
| FE · PR 2 (±130 baris non-test) | Simpan refresh token (IndexedDB), klien API single-flight + refresh proaktif, Kunci → logout, MSW, smoke AC5 | `apps/staff/src/features/auth/`, `apps/staff/src/lib/`, `apps/staff/src/mocks/`, `apps/staff/e2e/` |
| QA | Pakai ulang token (termasuk dua kali dalam masa tenggang), balapan rotasi, token antar perangkat/tenant, token mentah tidak muncul di log | `tests/security/` |

**Di luar scope:** refresh sesi backoffice (`kind = backoffice`, G1-2 menetapkan sumber tenant-nya), PIN offline, cabut sesi saat perangkat
dicabut (G1-3 `revokeDeviceSessions`) dan saat staf dinonaktifkan (G1-6), kunci layar otomatis saat diam.

[1] Okta, refresh token rotation (grace period default 30 dtk, 0–60): https://developer.okta.com/docs/guides/refresh-tokens/refresh-token-rotation/
