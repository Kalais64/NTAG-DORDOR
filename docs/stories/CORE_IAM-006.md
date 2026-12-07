# CORE_IAM-006 — Ganti kata sandi (wajib saat sandi sementara + sukarela) dan kebijakan kata sandi
**Modul:** CORE_IAM + lapisan platform (`platform/account`) · **BP:** BP-01.S1, BP-01.S5; BR-01-9 · **Backlog:** G1-2 (bagian 2/2)
· **Estimasi:** ≤0,5 hari agen · **Status:** Draft (review)
**Dependensi:** CORE_IAM-005 (tiket ganti sandi, fungsi `account_*`, sesi backoffice) · **Dibutuhkan oleh:** onboarding pilot (Owner dari
PLATFORM-004 menerima sandi sementara), CORE_IAM-008
**Konteks (≤5):** `CLAUDE.md`, `BP-01` (BR-01-9), `ERD.md` §4–5, `CORE_IAM-005.md`, `PLATFORM-004.md`.

**User story:** Sebagai Owner yang menerima kata sandi sementara dari operator, saya wajib membuat kata sandi sendiri sebelum bisa membuka
apa pun di backoffice, dan kapan saja saya bisa menggantinya; kata sandi yang mudah ditebak ditolak dengan alasan yang jelas.

## Aturan
- **Kebijakan (satu fungsi murni di `packages/contracts`, dipakai FE untuk petunjuk langsung dan BE untuk penegakan):** dinormalisasi NFKC;
  panjang ≥ `auth.password_min_length` (default 15, rentang 15–64, setelan platform; NIST SP 800-63B-4 untuk sandi faktor tunggal) dan ≤128;
  **tanpa** aturan komposisi (huruf besar/angka/simbol) dan tanpa kedaluwarsa berkala (NIST); spasi dan tempel (paste) diizinkan. Ditolak bila:
  ada di daftar sandi umum (±1.000 entri dari SecLists `10k-most-common`, lisensi MIT, file data di contracts), memuat bagian lokal email,
  nama brand keanggotaan, atau kata `seduhin` (tanpa beda huruf besar/kecil), atau sama dengan sandi saat ini. Galat 422 `PASSWORD_POLICY
  {reasons: ('too_short'|'too_long'|'common'|'contains_identity'|'same_as_current')[]}`.
- **Mode wajib:** `{changeTicket, newPassword}` (tiket 10 mnt dari CORE_IAM-005, klaim `aid` + `tokenVersion`). **Mode sukarela:** Bearer
  backoffice + `{currentPassword, newPassword}`; sandi saat ini diverifikasi argon2id dan gagal ikut dihitung ke kunci akun (`account_login_record`).
- Fungsi `sys_fn` baru `account_change_password(accountId, expectedTokenVersion, newHash) → {ok, code?}`: satu `UPDATE … WHERE token_version =
  expected` atomik → `password_hash`, `must_change_password = false`, `token_version`+1, `password_changed_at`, hitungan gagal 0; 0 baris →
  `STALE` → 401 (tiket/sesi lama). Hash argon2id dibuat di API; sandi mentah tidak pernah dicatat log (redaksi).
- **Setelah sukses:** mode wajib → respons sama dengan login (sesi langsung atau `select_tenant`); mode sukarela → sesi baru di tenant yang sama,
  family lama `revoked`. Sesi akun di tenant lain mati pada refresh berikutnya (`tokenVersion` berubah, CORE_IAM-005), jadi ≤15 mnt.
- **Audit:** `account.password_change` — mode wajib di `tenant_id` UUID nol (belum ada tenant, pola CORE_IAM-004); mode sukarela di tenant sesi
  (aktor user). Tanpa event outbox.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** Owner tenant `KOPC` hasil provisioning (sandi sementara, `must_change_password`) **When** login → 403 `changeTicket`; `newPassword` "kopisusu" → 422 `too_short`; "password1234567" → `common`; memuat bagian lokal email → `contains_identity`; frasa 18 karakter valid **Then** 200 sesi, `must_change_password` false, `token_version` 2, 1 audit; sandi sementara → 401; tiket yang sama dipakai lagi → 401 | `password-change.forced` |
| AC2 | **Given** Rina login di A **When** ganti sukarela dengan `currentPassword` salah → 401 dan `failed_login_count` +1; benar → 200 sesi baru **Then** refresh token lama → 401 (family `revoked`); sesi Rina di tenant lain → 401 pada refresh berikutnya | `password-change.voluntary` |
| AC3 | **Given** `auth.password_min_length=20` (non-default) **Then** 19 karakter → 422, 20 → 200; nilai setelan 10 (di luar rentang) → default 15; 129 karakter → 400; sandi berbentuk lebar penuh (NFKC) setara dengan bentuk biasanya; fungsi kebijakan yang sama lulus test unit di contracts (dipakai FE & BE) | `password-policy.unit`, `password-change.settings` |
| AC4 | **Isolasi tenant.** **Given** tiket akun X **Then** hanya akun X yang berubah (`aid` dari tiket bertanda tangan, bukan body); `expectedTokenVersion` usang → tanpa perubahan; audit mode wajib ber-UUID nol tidak terlihat `withTenant(A)`, audit mode sukarela Rina hanya terlihat di A; fungsi hanya dipanggil dari `platform/account/` | `password-change.isolation`, `tenant-context-sources.test.ts` |
| AC5 | **Given** layar "Buat kata sandi baru" di Chrome Android (tablet + HP) dan Safari iPad **Then** petunjuk panjang dan "bukan sandi umum" berubah saat mengetik, tombol tampil/sembunyi, `autocomplete="new-password"`, tempel diizinkan; galat 422 menampilkan alasan dalam Bahasa Indonesia; setelah sukses masuk shell backoffice. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-password-change.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/password.ts`)
| Unit | Bentuk |
|---|---|
| `POST /auth/password/change` | `{ changeTicket, newPassword }` \| (Bearer backoffice) `{ currentPassword, newPassword }` → 200 respons login CORE_IAM-005 · 401 · 422 `PASSWORD_POLICY {reasons}` |
| `GET /auth/password-policy` (publik) | `{ minLength, maxLength: 128 }` |
| Fungsi murni | `checkPassword(pw, { minLength, identity: string[] }) → { ok, reasons }` (cek "sama dengan saat ini" dilakukan BE lewat argon2id) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.account (`password_hash`, `must_change_password`, `token_version`, `password_changed_at`, `failed_login_count`) | tulis lewat `account_change_password` | platform |
| iam.auth_session | tulis (sesi baru, family lama `revoked`) | tenant |
| platform.platform_setting `auth.password_min_length` (baris default di migrasi), audit_log | baca / tulis | platform / tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±180 baris non-test; file daftar sandi umum tidak dihitung) | Fungsi + migrasi + setelan (±50), kebijakan + daftar di contracts (±40), use case 2 mode + endpoint (±70), kontrak (±20), test AC1–4 | `apps/api/drizzle/`, `apps/api/src/platform/account/`, `apps/api/src/modules/core-iam/`, `packages/contracts/src/iam/` |
| FE · PR 2 (±150 baris non-test) | Layar ganti sandi (wajib & dari menu akun), petunjuk langsung, MSW, smoke AC5 | `apps/staff/src/routes/backoffice/`, `apps/staff/src/features/backoffice-auth/`, `apps/staff/src/mocks/` |
| QA | Tiket dipakai ulang/dipalsukan, sandi di log, bypass kebijakan lewat Unicode | `tests/security/` |

**Di luar scope:** reset sandi lewat email ("lupa sandi"), MFA, cek sandi bocor lewat layanan luar (HIBP), reset oleh operator (CORE_IAM-008).
