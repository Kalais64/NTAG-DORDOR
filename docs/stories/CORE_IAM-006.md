# CORE_IAM-006 — Ganti kata sandi (wajib saat sandi sementara + sukarela) dan kebijakan kata sandi
**Modul:** CORE_IAM + lapisan platform (`platform/account`) · **BP:** BP-01.S1, BP-01.S5; BR-01-9 · **Backlog:** G1-2 (bagian 2/2)
· **Estimasi:** ≤0,5 hari agen · **Status:** Ready
**Dependensi:** CORE_IAM-005 (tiket ganti sandi, fungsi `account_*`, sesi backoffice) · **Dibutuhkan oleh:** onboarding pilot (Owner dari
PLATFORM-004 menerima sandi sementara), CORE_IAM-008
**Konteks (≤5):** `CLAUDE.md`, `BP-01` (BR-01-9), `ERD.md` §4–5, `CORE_IAM-005.md`, `PLATFORM-004.md`.

**User story:** Sebagai Owner yang menerima kata sandi sementara dari operator, saya wajib membuat kata sandi sendiri sebelum bisa membuka
apa pun di backoffice, dan kapan saja saya bisa menggantinya; kata sandi yang mudah ditebak ditolak dengan alasan yang jelas.

## Aturan
- **Kebijakan (satu fungsi murni di `packages/contracts`, dipakai FE untuk petunjuk langsung dan BE untuk penegakan):** dinormalisasi **NFC**
  sebelum dihitung dan di-hash (NIST SP 800-63B-4 §3.1.1.2; bentuk kompatibilitas seperti huruf lebar penuh **tidak** dilipat); panjang dihitung
  per code point, ≥ `auth.password_min_length` (default 15, rentang 15–64, setelan platform; sandi faktor tunggal) dan ≤128; **tanpa** aturan
  komposisi (huruf besar/angka/simbol) dan tanpa kedaluwarsa berkala (NIST); spasi dan tempel (paste) diizinkan. Ditolak bila **seluruh** sandi
  (huruf kecil; NIST: dibandingkan utuh, bukan potongan kata):
  ada di **daftar sandi umum** = entri ≥15 karakter dari SecLists `Passwords/Common-Credentials/10-million-password-list-top-100000.txt`
  (lisensi MIT; entri lebih pendek tidak perlu karena sudah ditolak panjang) + pola buatan: satu karakter berulang, urutan angka/keyboard
  berulang (`123456789012345`, `qwertyuiopasdfgh`, `1q2w3e4r5t6y7u8i`), dan kata umum yang diulang (`passwordpassword`, `iloveyouiloveyou`);
  file data terpisah di contracts (FE memuatnya lewat `import()` dinamis), jumlah entri dicatat di kepala file · `common`;
  atau sama dengan **kata konteks** — bagian lokal email, nama brand keanggotaan, `seduhin` — atau kata konteks yang hanya ditambah angka/tanda
  baca/diulang (`kopcentral123456`, `seduhinseduhin1`) · `contains_identity`; atau sama dengan sandi saat ini · `same_as_current`. Galat 422
  `PASSWORD_POLICY {reasons: ('too_short'|'too_long'|'common'|'contains_identity'|'same_as_current')[]}`.
- **Mode wajib:** `{changeTicket, currentPassword, newPassword}` — tiket sekali pakai 5 mnt dari CORE_IAM-005 (`{aid, tokenVersion, jti}`),
  dikonsumsi `account_ticket_redeem(jti, aid, tokenVersion, next=true)` → `AuthenticatedAccount` (+ `email`, nama tenant keanggotaan, `nextJti` tiket pengganti; ADR-002 Adendum 3
  butir 5c, Amandemen 1 butir 2). `currentPassword` = sandi sementara yang baru diketik di layar login (disimpan FE di memori sampai langkah ini), diverifikasi
  server (argon2id NFC) terhadap `password_hash` lewat definer `account_forced_password_hash` sebelum cek `same_as_current` (QA-I006-02); salah → 401 tanpa tiket pengganti, penghitung gagal tidak naik. 422 → body membawa `changeTicket` baru dari `nextJti`, jadi pengguna tidak perlu login ulang;
  tiket pengganti memakai `expires_at` tiket **asal** (rantai tidak memperpanjang batas 5 mnt sejak login; lewat batas → 401, login ulang).
  `email` dari fungsi hanya dipakai sebagai kata konteks kebijakan, tidak pernah dicatat mentah di log.
  **Mode sukarela:** Bearer backoffice + `{currentPassword, newPassword}`; email dari `account_auth_state(aid)` (akun terbukti lewat Bearer), sandi saat ini
  diverifikasi seperti login (`lookup` → argon2id → `record(challenge, success)`), jadi gagal ikut dihitung ke kunci akun dan respons gagal =
  401 `LOGIN_FAILED` seragam tanpa `details` (ADR-002 Adendum 3 Amandemen 1 butir 3).
- Fungsi `sys_fn` baru `account_change_password(accountId, expectedTokenVersion, newHash) → {ok, code?}`: satu `UPDATE … WHERE token_version =
  expected` atomik → `password_hash`, `must_change_password = false`, `token_version`+1, `password_changed_at`, hitungan gagal 0; 0 baris →
  `STALE` → 401 (tiket/sesi lama). Hash argon2id dibuat di API; sandi mentah tidak pernah dicatat log (redaksi).
- **Setelah sukses:** mode wajib → respons sama dengan login (sesi langsung atau `select_tenant`). **Mode sukarela, urutan dalam satu transaksi
  tenant sesi:** (1) kunci **semua** family `backoffice` user itu di tenant sesi (family sesi yang dipakai dan family perangkat lain) **terurut
  `family_id`** lalu baca ulang (ERD `iam.auth_session`, kunci family `0020`); (2) `account_change_password`; (3) cabut semua family yang terkunci
  (`revoked`); (4) terbitkan sesi baru di tenant yang sama. Urutan kunci sama dengan jalur cabut-banyak lain, jadi ganti sandi yang bersamaan dengan
  refresh tidak deadlock. Sesi akun di tenant lain mati pada refresh berikutnya (`tokenVersion` berubah, CORE_IAM-005), jadi ≤15 mnt.
- **Audit:** `account.password_change` — mode wajib di `tenant_id` UUID nol (belum ada tenant, pola CORE_IAM-004); mode sukarela di tenant sesi
  (aktor user). Tanpa event outbox.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1a | **Rantai tiket.** **Given** Owner tenant `KOPC` hasil provisioning (sandi sementara, `must_change_password`) **When** login → 403 `changeTicket`; `newPassword` "kopisusu" → 422 `too_short` + `changeTicket` baru (tiket lama → 401), dan tiap 422 berikutnya memakai tiket terbaru; `expires_at` tiket pengganti = `expires_at` tiket asal (baris grant), jadi 422 pada menit ke-4 lalu kirim ulang pada menit ke-5 + 1 dtk sejak login → 401; frasa 18 karakter valid **Then** 200 sesi, `must_change_password` false, `token_version` 2, 1 audit; sandi sementara → 401; tiket yang sama dipakai lagi → 401 | `password-change.forced.ticket-chain` |
| AC1b | **Kebijakan (mode wajib).** **Given** tiket sah Owner `KOPC` **Then** sama dengan sandi sementara → `same_as_current`; "passwordpassword" dan "123456789012345" (entri ≥15 karakter yang dijamin ada di file daftar) → `common`, juga "PasswordPassword" (tanpa beda huruf); bagian lokal email + angka hingga 15 karakter → `contains_identity`; frasa 18 karakter yang memuat nama brand di tengah kalimat ("pagi ini kopc ramai") → valid (bukan perbandingan potongan); log permintaan tidak memuat email mentah | `password-change.forced.policy` |
| AC2 | **Given** Rina login di A dari dua perangkat (family F1 = sesi yang dipakai, F2) **When** ganti sukarela dengan `currentPassword` salah → 401 `LOGIN_FAILED` (tanpa `details`) dan `failed_login_count` +1; benar → 200 sesi baru **Then** refresh token F1 dan F2 → 401 (keduanya `revoked`); sesi Rina di tenant lain → 401 pada refresh berikutnya. **Balapan:** ganti sandi sukarela bersamaan dengan refresh F2 (diulang ≥20×) → tanpa deadlock/timeout; refresh yang kalah → 401; selain sesi baru tidak ada family Rina di A yang masih `active` | `password-change.voluntary`, `password-change.revoke-race` |
| AC3 | **Given** `auth.password_min_length=20` (non-default) **Then** 19 karakter → 422, 20 → 200; nilai setelan 10 (di luar rentang) → default 15; 129 karakter → 400; sandi dengan `é` tersusun (U+00E9) dan terurai (`e` + U+0301) setara setelah NFC (login dengan bentuk lain → 200) dan dihitung 1 karakter, sedangkan huruf lebar penuh **tidak** setara dengan ASCII-nya (NFC, bukan NFKC); fungsi kebijakan yang sama lulus test unit di contracts (dipakai FE & BE) | `password-policy.unit`, `password-change.settings` |
| AC4 | **Isolasi tenant.** **Given** tiket akun X **Then** hanya akun X yang berubah (`aid` dari tiket bertanda tangan, bukan body); `expectedTokenVersion` usang → tanpa perubahan; audit mode wajib ber-UUID nol tidak terlihat `withTenant(A)`, audit mode sukarela Rina hanya terlihat di A; fungsi hanya dipanggil dari `platform/account/` | `password-change.isolation`, `tenant-context-sources.test.ts` |
| AC5 | **Given** layar "Buat kata sandi baru" di Chrome Android (tablet + HP) dan Safari iPad **Then** petunjuk panjang dan "bukan sandi umum" berubah saat mengetik, tombol tampil/sembunyi, `autocomplete="new-password"`, tempel diizinkan; galat 422 menampilkan alasan dalam Bahasa Indonesia; setelah sukses masuk shell backoffice. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-password-change.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/password.ts`)
| Unit | Bentuk |
|---|---|
| `POST /auth/password/change` | `{ changeTicket, currentPassword, newPassword }` \| (Bearer backoffice) `{ currentPassword, newPassword }` → 200 respons login CORE_IAM-005 · 401 `LOGIN_FAILED` · 422 `PASSWORD_POLICY {reasons, changeTicket?}` |
| `GET /auth/password-policy` (publik) | `{ minLength, maxLength: 128 }` |
| Fungsi murni | `checkPassword(pw, { minLength, identity: string[], current?: string }) → { ok, reasons }` (NFC; dipakai FE & BE) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.account (`password_hash`, `must_change_password`, `token_version`, `password_changed_at`, `failed_login_count`) | tulis lewat `account_change_password` | platform |
| platform.account_login_grant (tiket dikonsumsi, tiket pengganti) | lewat `account_ticket_redeem` | platform |
| iam.auth_session | tulis (sesi baru, family lama `revoked`) | tenant |
| platform.platform_setting `auth.password_min_length` (baris default di migrasi), audit_log | baca / tulis | platform / tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±180 baris non-test; file daftar sandi umum tidak dihitung) | Fungsi + migrasi + setelan (±50), kebijakan + daftar di contracts (±40), use case 2 mode + kunci family terurut + endpoint (±70), kontrak (±20), test AC1a–4 | `apps/api/drizzle/`, `apps/api/src/platform/account/`, `apps/api/src/modules/core-iam/`, `packages/contracts/src/iam/` |
| FE · PR 2 (±150 baris non-test) | Layar ganti sandi (wajib & dari menu akun), petunjuk langsung, MSW, smoke AC5 | `apps/staff/src/routes/backoffice/`, `apps/staff/src/features/backoffice-auth/`, `apps/staff/src/mocks/` |
| QA | Tiket dipakai ulang/dipalsukan, sandi di log, bypass kebijakan lewat Unicode | `tests/security/` |

**Di luar scope:** reset sandi lewat email ("lupa sandi"), MFA, cek sandi bocor lewat layanan luar (HIBP), reset oleh operator (CORE_IAM-008).
