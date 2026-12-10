# Uji keamanan CORE_IAM-005 (login backoffice, pilih tenant, sesi backoffice)

**Keputusan: LULUS** (0 Blocker/Major keamanan; 1 catatan/temuan regresi minor pada test pagar lama `plat005-refresh.security.test.mjs:91` — lihat tabel di bawah). Basis `50cb348` (`chore/ai-team-planning`, mencakup PR #46/#49/#50/#60/#61) · Postgres 16 cluster sendiri port **5469** (5432/5433 tidak disentuh), role `app` NOBYPASSRLS · API `dist/main.js` :3069 dengan kunci Ed25519 + `LOGIN_LOG_HMAC_KEY` sementara · jam asli.

## Skenario (`tests/security/iam005-backoffice-login.security.test.mjs`)
| Kelompok | Isi | Hasil |
|---|---|---|
| Enumerasi & dummy-hash | 401 `LOGIN_FAILED` byte-identik (tanpa `details`, bukan 423) untuk unknown / sandi salah / `disabled` / terkunci / `must_change_password` / 0-anggota · median waktu dummy-hash setara jalur argon2id nyata (mis. `badPw` 26,5 ms vs `unknown` 28,2 / `disabled` 24,9 / `locked` 24,2 ms) · normalisasi email & NFC, lockout 5× + 8× paralel (tepat 1 audit UUID nol), setelan di luar rentang (`3` → default 10), input strict 400 | 3/3 |
| Replay `loginTicket` & `sys_fn` | Multi-tenant berbagi 1 `jti` sekali pakai (pakai B → replay B & tiket A 401), balapan 5× paralel `select-tenant` (tepat 1× 200, 4× 401) · manipulasi `tid` / `alg:none` / kunci Ed25519 penyerang / grant kedaluwarsa / JWT `exp` lewat / `token_version` naik / akun `disabled` / `changeTicket` → 401 · pagar DB role `app`: `record(true)` tanpa `lookup` ditolak, `account_*` dalam `withTenant` ditolak `42501`, tabel `account`/`account_login_grant` & fungsi internal `permission denied` | 3/3 |
| `select-tenant` bukan anggota | Keanggotaan dicabut / tenant `closed` / `iam.user` `disabled` / tiket bertanda tangan sah dengan `tid` bukan anggota → **403 `NOT_A_MEMBER`** & tiket hangus · tenant `suspended` tetap 200 (BR-01-13) · 0 keanggotaan aktif / satu-satunya tenant `closed` / user `disabled` → 403 `NO_ACTIVE_MEMBERSHIP` | 1/1 |
| Isolasi lintas `kind` | Access token backoffice ditolak 401 di 8 endpoint POS/perangkat (`/pos/orders`, `/pos/catalog`, `/pos/staff`, `/shifts/current`, `/shifts/open`, `/iam/users/:id/pin-unlock`, `/outlets/:id/modules`, `/outlets/:id/stream`) · token POS PIN (Rina Owner), `Device`, & refresh backoffice ditolak 401 di `GET /bo/me` · cross-kind `/auth/refresh` & `/auth/logout` dengan/tanpa `Device` ditolak tanpa mengubah sesi pemilik | 2/2 |
| Refresh & balapan `lockFamily` | Rotasi normal (`no-store`, klaim tanpa `oid`/`did`, DB hanya SHA-256), body strict 400 · tenggang 2× → family `revoked` + 1 audit · 5× paralel → 2×200, 3×401, family `revoked` · balapan `lockFamily` deterministik (logout di belakang rotasi, refresh di belakang logout, pakai ulang vs rotasi, `token_version` naik saat refresh tertahan, akun `disabled` saat refresh tertahan) → 401 & seluruh family `revoked` · `iam.user` `disabled` → `/bo/me` 401 & refresh 401 + `revoked` | 3/3 |
| Isolasi tenant & rahasia | Multi-tenant `/bo/me` terisolasi, header `x-tenant-id`/`x-outlet-id` palsu diabaikan, logout A tidak mencabut B · refresh/access token klaim palsu (`aid`/`tid`/`sid`/expired/`sub` silang/`typ`) → 401 · RLS `iam.auth_session` (`backoffice`), trigger kolom akun & CHECK `device_id`, audit sentinel UUID nol (3 ejaan) ditolak untuk `app` · 0 kebocoran token/tiket/email/sandi/hash di tabel jejak & log API (log gagal login memuat `emailHmac` sesuai kunci) | 3/3 |

Total `iam005-backoffice-login.security.test.mjs`: **15/15 lulus, 0 gagal, 0 skip** (diulang 3× berturut-turut: 15/15 setiap kali).
Regresi suite E1/IAM-003/SIT (`e1-api`, `e1-isolation-input`, `e1-sit00`, `iam003-user-status`, `e1-flow`): **50/50 lulus, 0 gagal** · reproduksi terarah `plat005-refresh.security.test.mjs` (`rotasi: klaim`, baris 91): **0/1 lulus, 1 gagal** (`401 !== 400`, lihat QA-I005-01 di bawah).

## Temuan / Bug
| ID | Tingkat | Repro singkat | Hasil vs harapan | Pemilik |
|---|---|---|---|---|
| QA-I005-01 | **Minor** (regresi test pagar) | Jalankan `tests/security/plat005-refresh.security.test.mjs:91`: `POST /auth/refresh` dengan header `Device` dan `body.refreshToken = <POS accessToken JWT>` | Mengembalikan **401 `UNAUTHENTICATED`** (sebelum PR #46 mengembalikan **400 `VALIDATION`**). Akar: PR #46 memperluas `RefreshRequestSchema` menjadi `z.union([RefreshTokenSchema, SignedTokenSchema])` agar `/auth/refresh` mendukung refresh JWT backoffice. **Tidak ada celah keamanan** (access token tetap ditolak seragam 401 tanpa menyentuh sesi), tetapi `pnpm test:sit` merah di baris 91. File pagar lama tidak diubah sepihak — butuh putusan **Usulan**: (A) perbarui assertion baris 91 ke `is401(...)` (seragam dengan penolakan sesi lain), atau (B) validasi `RefreshTokenSchema` ketat pada cabang `Device` di `PinAuthController.refresh` agar tetap 400 | supervisor + backend / qa-security |

## Catatan (bukan bug, sesuai story)
| # | Temuan | Tindak lanjut |
|---|---|---|
| C1 | Sesi backoffice yang sudah terbit sebelum tenant di-`closed` atau keanggotaan dicabut tetap aktif sampai `account.token_version` naik atau `iam.user` dinonaktifkan (sesuai syarat `CORE_IAM-005.md` baris 59) | Wajib di story pencabutan keanggotaan & tutup tenant: naikkan `token_version` / nonaktifkan `iam.user` + cabut `auth_session` dalam transaksi yang sama |
| C2 | `AuthGuard` baris 74 memetakan `Bearer` ke `'backoffice'` bila `allowed.includes('backoffice')`; saat ini aman karena tidak ada route yang menggabung `'bearer'` dan `'backoffice'` | Catat agar tidak pernah memasang `@AuthSchemes('bearer', 'backoffice')` bersamaan di satu route |
| C3 | Rate limit IP untuk `/api/auth/login` & `/api/auth/select-tenant` berada di edge Cloudflare (bukan di proses API) | Verifikasi aturan Cloudflare saat uji lingkungan staging/pilot |

## Perintah
`local-pg.sh up` (`SEDUHIN_PG_PORT=5469`, data di `$TMPDIR`) · `node apps/api/dist/platform/db/migrate-cli.js` · `node apps/api/dist/seed/e1-cli.js` · `node apps/api/dist/main.js` (`API_PORT=3069`, log ke `$TMPDIR`) · `node --test --test-concurrency=1 tests/security/iam005-backoffice-login.security.test.mjs` (3×) · regresi `e1-api`, `e1-isolation-input`, `e1-sit00`, `iam003-user-status`, `e1-flow` + `--test-name-pattern='rotasi: klaim' tests/security/plat005-refresh.security.test.mjs`. Sesudahnya API & cluster 5469 dimatikan dan direktori sementara dihapus.

## Risiko belum teruji
Pengujian layar `/backoffice/login` dan penyimpanan refresh token IndexedDB terhadap API nyata di perangkat fisik iPad Safari & tablet Android (smoke AC5 FE berjalan lewat MSW di CI) · rate limiting edge Cloudflare · perilaku saat `must_change_password` diselesaikan (CORE_IAM-006) dan uji keamanan khusus izin per outlet backoffice (CORE_IAM-010).
