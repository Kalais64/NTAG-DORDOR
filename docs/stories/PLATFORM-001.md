# PLATFORM-001 — Tenancy: `withTenant` + RLS + schema platform/iam/device + test isolasi
**Modul:** lapisan platform (`platform/tenancy`) + schema Drizzle core-iam, core-device · **BP:** BP-01.S1–S2, S5–S6 (data), BP-03.S1
· **Estimasi:** ≤1 hari agen · **Status:** Approved
**Dependensi:** Sprint 0 #3 (monorepo, role DB `migrator`/`app`/`sys_relay`) · **Dibutuhkan oleh:** PLATFORM-002, PLATFORM-003, CORE_IAM-001
**Konteks (≤5):** `CLAUDE.md` (aturan wajib), `docs/architecture/ARCHITECTURE.md` §4, `docs/data/ERD.md` §4–5, `docs/stories/E1-seed.md`.

**User story:** Sebagai pemilik platform, saya ingin data setiap brand terisolasi di level database, agar bug query di aplikasi tidak
pernah bisa membocorkan data antar kafe.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** migrasi diterapkan **When** test membaca katalog Postgres **Then** setiap tabel di semua schema modul (saat ini `platform, iam, device`; schema baru otomatis ikut, **kecuali** `drizzle` (tabel migrasi), `pgboss`, dan schema sistem Postgres yang dikecualikan eksplisit di test) punya kolom `tenant_id` (kecuali allowlist `platform.tenant`, `platform.platform_setting`, `platform.account`), RLS `ENABLE` + `FORCE`, ≥1 policy; role `app` dan `sys_relay` `NOBYPASSRLS` dan bukan owner tabel. **Pagar pengganti allowlist (test yang sama):** tabel allowlist tanpa GRANT INSERT/UPDATE/DELETE ke `app`; `platform.account` tanpa GRANT SELECT ke `app` (diakses lewat fungsi SECURITY DEFINER); pengecekan berlaku begitu tabelnya ada. `sys_relay` hanya punya policy dan GRANT pada `platform.outbox_event` (SELECT, UPDATE kolom `seq`/`published_at`), tanpa GRANT ke schema modul/bisnis (hak di schema `pgboss` untuk mengirim job dibolehkan; ADR-001). `platform.outbox_event.seq` bertipe `bigint`, boleh kosong, unik. **Fungsi (ADR-002):** setiap fungsi `SECURITY DEFINER` di schema modul dimiliki `sys_fn`, punya `search_path` terkunci, dan `PUBLIC` tanpa EXECUTE; `sys_fn` `NOLOGIN NOBYPASSRLS` dan bukan owner tabel (lulus juga saat belum ada fungsi) | `rls-catalog.int.test.ts` |
| AC2 | **Given** seed tenant A dan B **When** `withTenant(A)` membaca setiap tabel tenant **Then** hanya baris `tenant_id = A`; insert baris `tenant_id = B` ditolak (WITH CHECK); update/delete baris B memengaruhi 0 baris. Test berjalan atas daftar tabel dari katalog, bukan daftar tulisan tangan | `tenant-isolation.int.test.ts` |
| AC3 | **Given** koneksi `app` tanpa `withTenant` **When** SELECT/INSERT ke tabel tenant **Then** SELECT = 0 baris, INSERT ditolak. **Given** transaksi `withTenant(A)` selesai **When** query berikutnya di koneksi pool yang sama tanpa konteks **Then** 0 baris (konteks `set_config(..., true)` tidak bocor) | `with-tenant.int.test.ts` |
| AC4 | **Given** event `pending` di outbox dan schema `pgboss` terpasang **When** sebagai `sys_relay` satu transaksi mengisi `seq` + `published_at` lalu `boss.send({ db })` memakai koneksi transaksi itu **Then** commit → `seq` terisi dan job ada; rollback → `seq` kosong dan tidak ada job (keduanya atomik). Hanya kemampuan role + transaksi yang diuji; loop relay di luar scope | `relay-atomic.int.test.ts` |

## Sketsa kontrak (internal, tanpa HTTP)
| Unit | Bentuk | Aturan |
|---|---|---|
| `TenantContext` | `{ tenantId, outletId?, userId?, deviceId? }` bertipe *branded* | hanya dibuat oleh AuthGuard (dari token), payload job, atau factory `forProvisioning()` CLI provisioning (UUIDv7 baru, PLATFORM-004); tidak bisa dibuat dari body/query/argumen |
| `withTenant(ctx, fn(tx))` | satu transaksi; `set_config('app.tenant_id', ctx.tenantId, true)` di awal | tanpa ctx → error sebelum query; semua repository wajib menerima `tx` |
| Policy RLS | `tenant_id = current_setting('app.tenant_id', true)::uuid` untuk USING dan WITH CHECK | `platform.tenant`: `id = …`; bentuk fisik ditentukan backend-engineer |

## Dampak data (11 tabel, atribut: `ERD.md` §4)
| Schema | Tabel | Level | Unik / catatan |
|---|---|---|---|
| platform | tenant, platform_setting | platform | `tenant.code` global; setting `key` unik, tanpa `tenant_id` |
| platform | idempotency_record, outbox_event, audit_log | tenant | (`tenant_id`, `key`) unik; audit append-only; `outbox_event.seq` bigint unik, kosong sampai diisi relay saat publish (kursor SSE `?since=<seq>`; `id` tetap kunci idempotensi) |
| iam | outlet, user, role, role_permission, user_outlet_role | tenant (outlet: akar) | `outlet.code` unik per tenant; (user, outlet) `NULLS NOT DISTINCT` |
| device | device | outlet | `code` unik per outlet; `token_version` int (1) |
Tabel untuk seed bagian 1 (`E1-seed.md`: tenant, outlet, `platform_setting`, peran & izin, staf ber-PIN, perangkat). Seed bagian 1
sendiri dimiliki **PLATFORM-004** (butuh `defaultRoles` + `syncSystemRoles`).
Tabel platform berikutnya (`subscription`, `outlet_module`, `user_tenant_membership`, `pairing_code`) punya `tenant_id` dan tidak masuk allowlist (`ERD.md` §1).

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE | Schema Drizzle platform/iam/device, migrasi + policy RLS (+ policy/GRANT `sys_relay`), `withTenant` + `TenantContext`, 4 test (seed bagian 1 dibangun PLATFORM-004) | `apps/api/src/platform/tenancy/` (+ schema tenant, platform_setting, idempotency_record), `apps/api/src/platform/outbox/`, `apps/api/src/platform/audit/` (schema masing-masing), `apps/api/src/modules/core-iam/infra/`, `apps/api/src/modules/core-device/infra/`, `apps/api/drizzle/`, `apps/api/src/seed/` |
| FE | — | — |
| DevOps | Skrip `db:migrate` (role `migrator`, juga memasang schema `pgboss`) dan `db:seed:e1`; role `sys_fn` di bootstrap (ADR-002); job CI integrasi menjalankan test sebagai `app`/`sys_relay` di Testcontainers | root `package.json`, `turbo.json`, `.github/workflows/` |

**Di luar scope:** schema catalog/pos/shift + GRANT (PLATFORM-002), interceptor idempotensi (PLATFORM-003), account,
user_tenant_membership, pairing_code, auth_session, processed_event, loop relay outbox (advisory lock, push SSE), fungsi `SECURITY DEFINER` (PLATFORM-004).
