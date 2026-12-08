# PLATFORM-004 — Provisioning tenant lewat fungsi `SECURITY DEFINER` (`sys_fn`)
**Modul:** lapisan platform (`platform/provisioning`, port `TenantDefaultsPort`) + adapter core-iam · **BP:** BP-01.S1; BR-01-5, BR-01-6, BR-01-9 · ADR-002 (+adendum)
· **Estimasi:** ≤1 hari agen · **Status:** Review · **Wajib selesai sebelum onboarding pilot**
**Dependensi:** PLATFORM-001 (allowlist + test katalog fungsi), PLATFORM-002 (GRANT `platform.tenant`), role `sys_fn` di bootstrap
**Konteks (≤5):** `CLAUDE.md`, `docs/adr/0002-security-definer-functions.md`, `BP-01`, `ERD.md` §1, §4–5, `PLATFORM-001.md`.

**User story:** Sebagai operator Seduhin, saya ingin mendaftarkan kafe pilot (brand + owner) dengan satu perintah yang teraudit, agar
kafe siap login tanpa memberi aplikasi hak lintas tenant.

## Aturan
- **Pemanggil:** CLI di image API, dijalankan `docker compose exec api node dist/cli.js provision:tenant --code … --name … --owner-email …
  --owner-name … --note …` (runbook DevOps). `NestFactory.createApplicationContext` + `node:util parseArgs`, tanpa dependensi baru; tanpa endpoint HTTP.
- **Sumber ketiga `TenantContext`** (selain AuthGuard dan payload job): factory `forProvisioning()` di `platform/provisioning` yang selalu
  membuat `tenantId` UUIDv7 baru, tidak pernah dari argumen. Hanya CLI provisioning yang boleh mengimpornya (aturan dependency-cruiser).
- **Satu transaksi** `withTenant(forProvisioning())` sebagai `app`: (1) fungsi `platform.provision_tenant`; (2) bila `ok`, port
  `TenantDefaultsPort.apply` dan outbox `TenantProvisioned` v1; (3) commit. Galat teknis (bukan penolakan bisnis) → rollback penuh.
- **Port, bukan facade:** `platform/provisioning` tidak mengimpor modul (aturan depcruise `platform-not-to-modules`). `TenantDefaultsPort`
  didefinisikan di `platform/provisioning` (token DI) dan diimplementasikan `TenantDefaultsAdapter` di core-iam, sama dengan pola `DeviceStatusPort`.
- **Penolakan bisnis tidak di-RAISE:** fungsi menulis `audit_log` `result=rejected` lalu mengembalikan `{ ok:false, code }`; CLI melewati
  langkah (2), **commit** (audit tersimpan), lalu keluar dengan exit ≠0. Kode: `RATE_LIMITED`, `VALIDATION`, `TENANT_ID_MISMATCH`, `TENANT_CONFLICT`.
- **Urutan di fungsi (wajib):** (a) `pg_advisory_xact_lock(<kunci tetap per action>)` sebagai pernyataan pertama, agar sesi paralel
  diserialkan (tanpa lock, 3 sesi paralel lolos semua di PG16; pola yang sama untuk penebusan pairing); (b) **rate-limit sebelum validasi**:
  jumlah `audit_log` `action='tenant.provision'` 1 jam terakhir (termasuk `rejected`) ≥ `provisioning.max_per_hour` (default 5, rentang 1–50,
  setelan platform) → `RATE_LIMITED`; dibaca lewat policy `TO sys_fn` SELECT `action='tenant.provision'` dengan GRANT kolom (`action`,
  `occurred_at`) saja; (c) validasi input, email di-lowercase; `p_tenant_id ≠ app.tenant_id` → `TENANT_ID_MISMATCH`; (d) tulis.
- **Tulis tanpa SELECT dulu:** `INSERT … ON CONFLICT DO NOTHING` + `GET DIAGNOSTICS … ROW_COUNT` (SELECT dulu tidak bisa melihat baris yang
  disembunyikan RLS, lalu INSERT kena `unique_violation`, rollback, dan audit ikut hilang). `tenant` 0 baris (id atau `code` sudah ada) →
  `TENANT_CONFLICT`. `subscription` (`trial`, kuota 1) · `account` (0 baris = email sudah ada → baca `id` lewat GRANT kolom, kata sandi
  tidak diubah) · `user_tenant_membership` (`active`, `user_id` = `owner_user_id`) · `audit_log` `tenant.provision` (`tenant_id` = konteks,
  tanpa FK, aktor `platform-cli`, `reason` = note, `result`). Keluaran minimal `{ ok, code?, accountId?, accountCreated? }`.
- **Hak `sys_fn` (ADR-002):** INSERT `tenant`/`subscription`/`user_tenant_membership`/`audit_log` hanya baris tenant konteks; `account`
  GRANT kolom SELECT (`id`, `email`, `status`) + INSERT, tanpa akses `password_hash` untuk dibaca; SELECT `platform_setting` kunci
  `provisioning.*`; tanpa hak di `iam`, `pos`, `shift`, `catalog`, `device`; tanpa CREATE di schema mana pun.
- **Migrasi kepemilikan (urutan wajib):** `REVOKE EXECUTE FROM PUBLIC` + `GRANT EXECUTE TO app` → `GRANT CREATE ON SCHEMA platform TO sys_fn`
  → `ALTER FUNCTION … OWNER TO sys_fn` → `REVOKE CREATE … FROM sys_fn`. Fungsi `SET search_path = pg_catalog, platform`, objek berkualifikasi schema.
- **Adapter core-iam** (sebagai `app`, RLS biasa): lima peran bawaan BR-01-6 (`is_system`) + izin dari **satu sumber bersama** dengan
  seed E1 (`defaultRoles` di `core-iam/domain/default-roles.ts`, diekspor lewat `core-iam/index.ts`; seed tidak mengimpor `domain/`),
  `iam.user` owner (`id` = `owner_user_id`, `account_id`), `user_outlet_role` Owner dengan `outlet_id = NULL` (= semua outlet, unik
  `NULLS NOT DISTINCT`).
- _Catatan (8 Des 2026): aturan `sinceVersion`/`defaults_version` di bawah DIGANTI registry izin per modul + buku `iam.role_default_grant` (CORE_IAM-002, PR #26); kode diganti di PR BE CORE_IAM-002._
- **Sync izin idempoten** (`syncSystemRoles(tx)`, dipakai adapter dan seed): setiap izin bawaan punya `sinceVersion`; sync hanya **menambah**
  izin dengan `sinceVersion > role.defaults_version` ke peran `is_system` (`ON CONFLICT DO NOTHING`), lalu menaikkan `defaults_version`.
  Tidak pernah menghapus, dan izin yang sengaja dicabut tidak dikembalikan. Izin modul opsional didaftarkan modulnya sendiri ke
  registry core-iam (multi-provider DI, arah mod → core); core-iam tidak mengenal izin modul opsional.
- **Kata sandi sementara** (akun baru saja): `crypto.randomBytes`, ≥16 karakter, di-hash argon2id di CLI, dicetak sekali ke stdout, di-redact
  dari log aplikasi; akun `must_change_password = true`.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** DB seed E1 **When** provisioning `--code KOPC --owner-email Baru@Contoh.id` **Then** exit 0; 1 tenant `trial`, 1 subscription kuota 1, akun `baru@contoh.id` `must_change_password`, keanggotaan `active` ke `owner_user_id`, 5 peran + izin identik dengan seed E1, `user_outlet_role` Owner `outlet_id = NULL`, 1 audit `result=ok`, 1 `TenantProvisioned`; kata sandi ≥16 karakter tercetak sekali | `provision-tenant.happy` |
| AC2 | **Given** email owner sudah punya akun di tenant A **When** provisioning tenant C dengan email itu (huruf besar/kecil beda) **Then** akun dipakai ulang (`accountCreated=false`), `password_hash` tidak berubah, keanggotaan A utuh, keanggotaan C baru, tidak ada kata sandi tercetak | `provision-tenant.existing-account` |
| AC3 | **Isolasi tenant.** **Given** tenant A, B **When** (a) `withTenant(A)` + `p_tenant_id = A` **Then** `TENANT_CONFLICT`, commit menyimpan satu audit `rejected`, 0 baris tenant/subscription/account/membership/iam berubah di A/B; **When** (b) `p_tenant_id ≠` konteks **Then** `TENANT_ID_MISMATCH`, idem; **When** (c) `code` milik B dengan tenant baru **Then** `TENANT_CONFLICT` tanpa `unique_violation` dan audit tetap tersimpan. **When** `SET ROLE sys_fn` **Then** SELECT `platform.audit_log` hanya melihat baris `action='tenant.provision'`, kolom selain `action`/`occurred_at` ditolak; SELECT `iam.user`/`pos.order` A ditolak; SELECT `account.password_hash` ditolak; UPDATE `platform.tenant` A ditolak. Setelah provisioning C, `withTenant(C)` tidak melihat A/B dan `withTenant(A)` tidak melihat C | `provision-tenant.tenant-isolation` |
| AC4 | **Given** email tidak valid atau `note` kosong **Then** `VALIDATION`, exit ≠0, hanya baris audit `rejected` tersimpan. **Rate-limit (penghitung diisolasi:** kasus ini memakai DB Testcontainers sendiri tanpa audit `tenant.provision` lain**)** **Given** 5 panggilan dalam 1 jam, campuran `ok` dan `rejected` **When** panggilan ke-6, bahkan dengan input tidak valid **Then** `RATE_LIMITED` (dicek sebelum validasi), exit ≠0, diaudit | `provision-tenant.rejections`, `provision-tenant.rate-limit` |
| AC6 | **Given** batas 5 dan 4 audit dalam 1 jam **When** 3 sesi memanggil fungsi paralel **Then** tepat 1 lolos dan 2 `RATE_LIMITED` (advisory lock menyerialkan). **Given** izin `pos.payment.cash` dicabut dari peran Kasir lewat CLI operator, dan rilis baru menambah izin bawaan X (versi 2) **When** `syncSystemRoles` dijalankan 2× **Then** X ditambahkan sekali, `pos.payment.cash` tidak dikembalikan, `role.defaults_version = 2`, tanpa baris ganda | `provision-tenant.concurrency`, `default-roles.sync` |
| AC5 | **Given** katalog Postgres **Then** `provision_tenant` lulus test fungsi PLATFORM-001 (pemilik `sys_fn`, `search_path` terkunci, `PUBLIC` tanpa EXECUTE, hanya `app` EXECUTE); `sys_fn` tanpa CREATE di schema mana pun dan tanpa GRANT di `iam/pos/shift/catalog/device`; dependency-cruiser menolak impor `forProvisioning` di luar CLI provisioning, `forSeed` di luar `src/seed`/test, impor `platform/` → `modules/`, dan impor `core-iam/domain/` dari luar core-iam | `rls-catalog.int.test.ts`, `depcruise` |

## Sketsa kontrak (satu nama parameter untuk fungsi, use case, dan facade)
| Unit | Bentuk |
|---|---|
| CLI → use case (Zod strict) | `{ code: 2–12 A-Z0-9, name: 1–80, ownerEmail: email, ownerName: 1–60, note: 1–200 }` → stdout `{ ok, code?, tenantId, ownerUserId, accountCreated, tempPassword? }` |
| Fungsi SQL | `platform.provision_tenant(p_tenant_id uuid, p_code text, p_name text, p_owner_email text, p_owner_password_hash text, p_owner_user_id uuid, p_note text) → jsonb { ok, code?, accountId?, accountCreated? }` |
| Port `platform/provisioning` | `TenantDefaultsPort.apply(tx, { tenantId, ownerUserId, accountId, ownerName }) → void` (token DI; adapter `TenantDefaultsAdapter` di core-iam) |
| Ekspor `core-iam/index.ts` | `defaultRoles` (5 peran BR-01-6, izin + `sinceVersion`), `syncSystemRoles(tx)`, registry izin modul opsional |
| Event v1 | `TenantProvisioned { tenantId, code, name, ownerUserId, provisionedAt }` |

## Dampak data
| Tabel | Tulis oleh | Level |
|---|---|---|
| platform.tenant, subscription, account, user_tenant_membership, audit_log | fungsi (`sys_fn`) | platform / tenant |
| iam.role (+`defaults_version`), role_permission, user, user_outlet_role | `app` lewat adapter core-iam (`TenantDefaultsPort`) | tenant |
| platform.outbox_event | `app` | tenant |
| platform.platform_setting `provisioning.max_per_hour`, audit_log (`action`, `occurred_at`) | baca (fungsi) | platform / lintas tenant terbatas |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±360 baris non-test) | Migrasi fungsi (advisory lock, `ON CONFLICT`, `platform.uuid_v7()`) + policy/GRANT `sys_fn` + urutan kepemilikan + setelan default (±140), use case + port + factory `forProvisioning` + `cli.ts` (±100), `default-roles.ts` + `syncSystemRoles` + registry (±70), adapter (±40), **seed E1 bagian 1** (`seed/e1.ts`, `db:seed:e1`; pemilik bagian 1, `E1-seed.md`), aturan dependency-cruiser, test AC1–6 | `apps/api/drizzle/`, `apps/api/src/platform/provisioning/`, `apps/api/src/cli.ts`, `apps/api/src/modules/core-iam/` (`index.ts`, `application/`, `domain/default-roles.ts`, `infra/tenant-defaults.adapter.ts`), `apps/api/src/seed/`, `packages/contracts/src/platform/`, `.dependency-cruiser.*` (tambah aturan saja) |
| FE | — | — |
| DevOps · PR 2 (±80 baris) | Role `sys_fn` (`NOLOGIN NOBYPASSRLS`, `migrator` anggota `INHERIT FALSE`) di `infra/postgres/init/10-roles.sh`; layanan `api` di `infra/home-server/compose.yml` (image memuat `dist/cli.js`); runbook provisioning | `infra/postgres/init/`, `infra/home-server/` |
| QA · uji keamanan (±120 baris test) | Bajak `search_path` (objek bayangan di `public`/`pg_temp`), EXECUTE dari role lain, injeksi lewat `code`/`name`/`note`, bypass rate-limit, kata sandi tidak muncul di log (redact) dan memakai `crypto.randomBytes` ≥16 karakter | `apps/api/test/security/provision-tenant.sec.test.ts` |

**Di luar scope:** UI admin Seduhin, buat outlet (BP-01.S2), login backoffice + ganti kata sandi wajib, ubah status langganan (BP-01.S8),
penebusan `pairing_code` (story pairing CORE_DEVICE).
