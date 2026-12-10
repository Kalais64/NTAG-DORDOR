# CORE_IAM-008 — Reset kata sandi oleh operator (CLI `account:reset-password --tenant-code`)
**Modul:** lapisan platform (`platform/provisioning`, `platform/account`) + CORE_IAM (cabut sesi) · **BP:** BP-01.S5, BP-01.S8; BR-01-9
· **Backlog:** G1-9 · **Estimasi:** ≤0,5 hari agen · **Status:** Draft (re-review)
**Dependensi:** CORE_IAM-004 (resolver `--tenant-code`, `forOperator`, lock `platform-cli`), CORE_IAM-005 (`token_version`, sesi backoffice),
CORE_IAM-006 (ganti sandi wajib; **merge sesudah CORE_IAM-006 BE**: area `platform/account/` + migrasi fungsi `sys_fn` sama, seri), PLATFORM-004 (generator sandi sementara) · **Dibutuhkan oleh:** onboarding/pemulihan pilot (CORE_IAM-002: Owner
terblokir PIN dan lupa sandi)
**Konteks (≤5):** `CLAUDE.md`, `adr/0002-security-definer-functions.md` (Adendum 1–2), `CORE_IAM-004.md`, `CORE_IAM-005.md`, `ERD.md` §4–5.

**User story:** Sebagai operator Seduhin, saat Owner kafe pilot lupa kata sandi dan meminta lewat WhatsApp, saya mereset kata sandinya dengan
satu perintah teraudit di server, tanpa mengetik `tenant_id`, lalu menyerahkan sandi sementara yang wajib diganti saat login.

## Aturan
- Perintah: `cli.js account:reset-password --tenant-code KOPC --email owner@contoh.id --note "permintaan Owner via WA 7/12" [--multi-tenant-ack]`.
  Argumen tidak valid / `--note` kosong → exit 2 sebelum transaksi, tanpa audit (ADR-002 Ad. 2 butir 2). Identitas peminta diverifikasi
  operator di luar sistem (SOP runbook: telepon balik ke nomor Owner yang terdaftar saat onboarding).
- Resolve tenant (CORE_IAM-004, autocommit) → `withTenant(forOperator(tenantId))` + `pg_advisory_xact_lock('platform-cli' + tenant)` → fungsi `sys_fn`
  `platform.account_reset_password(p_email, p_new_hash, p_note, p_multi_tenant_ack) → jsonb {ok, code?, accountId?, userId?, otherTenantCount?}`
  (pola ADR-002: lock per action pertama → rate-limit → validasi → tulis; penolakan lewat nilai kembali + audit `rejected`).
- **Lingkup rate-limit = per tenant konteks:** fungsi menghitung baris `audit_log` action `account.password_reset` (hasil `ok` dan `rejected`,
  kecuali `RATE_LIMITED` agar penolakan tidak memperpanjang blokir) milik `app.tenant_id` dalam 1 jam bergulir; ≥ `cli.password_reset_max_per_hour`
  (ERD Katalog setelan) → `RATE_LIMITED`. _Alasan:_ batas per sasaran (OWASP Authentication/Forgot Password: batasi per akun/sumber daya),
  terbaca di bawah RLS tenant tanpa membaca audit lintas tenant (fungsi tidak perlu hak baca global), dan sejalan dengan lock `platform-cli` per
  tenant; skrip operator yang lepas kendali tetap tertahan per tenant, sedangkan akses lintas tenant sudah dibatasi akses shell server.
- Fungsi hanya menyentuh akun yang punya keanggotaan `active` di **tenant konteks** (`app.tenant_id`); selain itu `NOT_FOUND`. Akun yang juga anggota
  aktif tenant lain → `MULTI_TENANT_ACCOUNT {otherTenantCount}` kecuali `--multi-tenant-ack` (akun global: reset berlaku di semua brand; dicatat
  `after.multiTenant = true`). Sukses: `password_hash` baru, `must_change_password = true`, `token_version`+1, `failed_login_count` 0,
  `login_locked_until` kosong (**reset sekaligus membuka kunci login** — jalur pemulihan bila email Owner dikunci berulang oleh penyerang,
  ADR-002 Adendum 3 butir 8), semua `account_login_grant` akun itu yang belum dikonsumsi diisi `consumed_at` (challenge/tiket lama mati),
  `password_changed_at`; audit `account.password_reset` di tenant konteks (`actor_label=platform-cli`, `reason` = note).
- Dalam transaksi yang sama (role `app`, RLS): semua `auth_session` `backoffice` user keanggotaan itu di tenant konteks `revoked` (family dikunci terurut `family_id` sebelum dicabut, ERD `iam.auth_session` `0020`; bersamaan dengan refresh → tanpa deadlock). Sesi di tenant lain
  mati pada refresh berikutnya (`token_version`, CORE_IAM-005). **PIN tidak direset** (reset PIN lewat backoffice, CORE_IAM-007).
- Sandi sementara: `crypto.randomBytes`, panjang max(20, `auth.password_min_length`), argon2id di CLI, dicetak **sekali** ke stdout, diredaksi
  dari log dan tidak pernah masuk audit. Hanya `platform/provisioning/` yang memanggil fungsi (test sumber pola `MINT_ALLOWED`).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** Owner `baru@contoh.id` di `KOPC` dengan sesi backoffice aktif dan PIN **When** `account:reset-password --tenant-code KOPC --email Baru@Contoh.id --note "lupa sandi"` **Then** exit 0, stdout `{ok:true, tempPassword}` (≥20 karakter), `must_change_password` true, `token_version` +1, sesi backoffice `revoked`, 1 audit `ok` + note; sandi lama → 401. **Given** akun yang sama terkunci (`login_locked_until` = now + 10 mnt) dan punya challenge + tiket belum terpakai **When** reset **Then** kunci kosong, hitungan 0, keduanya `consumed_at` terisi (`record`/`ticket_redeem` dengan grant lama → `{ok:false}`); sandi sementara → 403 `PASSWORD_CHANGE_REQUIRED`; `pin_hash` tidak berubah | `cli.reset-password.happy` |
| AC2 | **Given** `rina@kota.id` anggota A saja **When** reset dengan `--tenant-code KOPC` **Then** exit 1 `NOT_FOUND`, audit `rejected` di KOPC, akun tidak berubah. **Given** akun anggota A dan KOPC **When** tanpa `--multi-tenant-ack` → exit 1 `MULTI_TENANT_ACCOUNT {otherTenantCount: 1}`; dengan ack → exit 0, `after.multiTenant` true. `--note ""` → exit 2 tanpa audit; `--tenant-code TIDAKADA` → exit 1 `NOT_FOUND` (resolver) | `cli.reset-password.rejections` |
| AC3 | **Isolasi tenant & katalog.** **Given** reset di KOPC **Then** audit hanya terlihat `withTenant(KOPC)`, tidak di A; sesi backoffice akun itu di A tidak disentuh langsung tetapi refresh-nya → 401; fungsi: pemilik `sys_fn`, `search_path` terkunci, EXECUTE hanya `app`, tanpa SELECT `password_hash`, dipanggil hanya dari `platform/provisioning/`; sandi sementara tidak muncul di log aplikasi maupun `audit_log` | `cli.reset-password.tenant-isolation`, `rls-catalog.int.test.ts`, `tenant-context-sources.test.ts` |
| AC4 | **Given** dua reset paralel untuk akun yang sama di KOPC **Then** berurutan (lock `platform-cli`), `token_version` +2, hanya sandi sementara terakhir yang berlaku. **Given** `cli.password_reset_max_per_hour=2` (non-default) dan 2 audit 1 jam terakhir **When** perintah ke-3 **Then** exit 1 `RATE_LIMITED`, diaudit `rejected`; pada saat yang sama reset di tenant A (0 audit) → exit 0 (batas per tenant). **Balapan:** reset bersamaan dengan refresh sesi backoffice akun itu di KOPC (2 family, diulang ≥20×) → tanpa deadlock/timeout; refresh yang kalah → 401; tidak ada sesi backoffice akun itu di KOPC yang masih `active` | `cli.reset-password.concurrency`, `cli.reset-password.rate-limit`, `cli.reset-password.revoke-race` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| CLI (Zod strict, `packages/contracts/src/platform/`) | `{ tenantCode, email: email ≤254, note: 1–200, multiTenantAck: boolean = false }` → stdout `{ ok, code?: 'NOT_FOUND'\|'MULTI_TENANT_ACCOUNT'\|'RATE_LIMITED', otherTenantCount?, tempPassword? }` · exit 0/1/2/3 |
| Fungsi SQL | `platform.account_reset_password(p_email text, p_new_hash text, p_note text, p_multi_tenant_ack boolean) → jsonb` |
| Facade core-iam (lewat port `SessionRevokerPort` di `platform/provisioning`, adapter core-iam) | `revokeBackofficeSessions(tx, userId) → { revoked: number }` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.account | tulis lewat fungsi `sys_fn` (policy UPDATE kolom sandi/kunci/versi; tanpa SELECT `password_hash`) | platform |
| platform.account_login_grant | tulis lewat fungsi (`consumed_at` grant akun itu) | platform |
| platform.user_tenant_membership | baca lewat fungsi | tenant |
| iam.auth_session | tulis (`revoked`) lewat port | tenant |
| platform.audit_log, platform_setting `cli.password_reset_max_per_hour` (baris default di migrasi) | tulis / baca | tenant / platform |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±200 baris non-test) | Migrasi fungsi + policy/GRANT + setelan (±80), perintah CLI + use case (±60), port + adapter cabut sesi (±25), kontrak (±15), action audit (±5), test AC1–4 | `apps/api/drizzle/`, `apps/api/src/platform/{provisioning,account}/`, `apps/api/src/cli.ts`, `apps/api/src/modules/core-iam/`, `packages/contracts/src/platform/` |
| DevOps (±15 baris) | Runbook: verifikasi peminta (telepon balik), perintah, serah sandi sementara lewat kanal terpisah; kasus "Owner tidak bisa login berulang" (kemungkinan kunci oleh penyerang) → reset + cek log `auth.login_failed` per HMAC email/IP | `infra/home-server/README.md` |
| QA | Reset akun tenant lain lewat `--tenant-code` salah, sandi di log, bypass rate-limit, injeksi argumen | `tests/security/` |

**Di luar scope:** "lupa sandi" mandiri lewat email (butuh layanan email), reset PIN (CORE_IAM-007), nonaktifkan akun, UI admin Seduhin.
