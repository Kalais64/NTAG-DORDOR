# CORE_IAM-004 — Buat outlet lewat CLI operator (resolver kode tenant, `forOperator`, kuota, `OutletCreated`)
**Modul:** CORE_IAM (facade `CoreIam.createOutlet`) + lapisan platform (`platform/provisioning`) + CLI (`apps/api/src/cli.ts`) · **BP:** BP-01.S2;
BR-01-1, BR-01-2, BR-01-8 · **Backlog:** G1-1 · **Estimasi:** ≤1 hari agen · **Status:** Approved (#17)
**Dependensi:** PLATFORM-006 (`outbox.add` + `outletId` eksplisit), PLATFORM-011 (`audit.record`), PLATFORM-004 (pola CLI + `sys_fn`, sudah merge);
baru **Ready** setelah ADR-002 Adendum 3 (PM: `outlet:create`, `forOperator`, lock kuota di facade, sentinel UUID nol, policy `tenant.resolve`) merge ·
**Dibutuhkan oleh:** CORE_POS-004 (G1-4), PLATFORM-010, G1-9, G1-11 (resolver + factory), G1-2/G1-6 (outlet pertama), G1-3 (pairing)
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `ERD.md` §3–5, `adr/0002-security-definer-functions.md` (Adendum 2 + Adendum 3), `PLATFORM-004.md`.

**User story:** Sebagai operator Seduhin saat onboarding, saya membuat outlet kafe pilot dengan satu perintah teraudit yang menghormati
kuota langganan, tanpa pernah mengetik `tenant_id`, agar saat Owner pertama kali login outletnya sudah ada lengkap dengan setelan bawaan.

## Aturan
- **Resolver (ADR-002 Ad. 2):** fungsi `sys_fn` `platform.resolve_tenant_code(p_code text) → jsonb {ok, tenantId?, code?}`: advisory lock per
  action → rate-limit dari `audit_log` (`cli.resolve_max_per_hour`, default 60, rentang 10–600, setelan platform) → cari `code` → audit
  `tenant.resolve` (`actor_label=platform-cli`; tidak ditemukan → `result=rejected`, `tenant_id` = UUID nol). `search_path` terkunci,
  `EXECUTE` hanya `app`, hanya `platform/provisioning/` yang memanggil (test sumber pola `MINT_ALLOWED`).
- **Policy `sys_fn` baru di `audit_log`:** INSERT `WITH CHECK (action = 'tenant.resolve' AND actor_label = 'platform-cli')` + SELECT
  `USING (action = 'tenant.resolve')` (kolom `action, occurred_at`, GRANT kolom dari 0005) untuk rate-limit. Baris UUID nol tidak terlihat
  `withTenant` tenant mana pun. `platform.tenant` diberi CHECK `id <> '00000000-0000-0000-0000-000000000000'`. Juga policy SELECT `sys_fn`
  di `platform.tenant` + `GRANT SELECT (id, code)`, dan policy SELECT `sys_fn` di `platform_setting` untuk kunci `cli.resolve_max_per_hour`
  (0005 hanya `provisioning.*`). Semua policy/GRANT ini masuk test katalog AC3.
- **Transaksi resolver sendiri:** resolver dipanggil sebagai **satu statement autocommit** di pool `app` tanpa `set_config` (tanpa konteks
  tenant), hanya dari `platform/provisioning`; commit otomatis **sebelum** `withTenant(forOperator)` dibuka, agar audit `tenant.resolve` (dan
  hitungan rate-limit) tidak hilang bila transaksi bisnis rollback. Tidak ada pintu transaksi baru di samping `withTenant`.
- Factory `forOperator(tenantId)` di `platform/provisioning` membangun `TenantContext` (tanpa outlet) hanya dari keluaran resolver (masuk
  `MINT_ALLOWED`). `mintTenantContext` menolak UUID nol (cek eksplisit + test). Dipakai ulang PLATFORM-010, G1-9, G1-11.
- Perintah: `cli.js outlet:create --tenant-code KOPA --code SNP --name "Kopi A Senopati" [--timezone Asia/Jakarta] [--day-cutoff 04:00]
  [--npwpd …] [--receipt-header …] [--receipt-footer …] --note "…"`. Argumen tak valid / `--note` kosong → exit 2 sebelum transaksi, tanpa audit.
- **Satu transaksi** `withTenant(forOperator)` + lock `platform-cli` per tenant (ADR-002 Ad. 2 butir 6) → port `OutletCreatorPort.create(tx, input)`
  (token DI; lapisan platform dilarang memanggil modul langsung, `platform-not-to-modules`). Adapter core-iam memanggil facade
  `CoreIam.createOutlet(tx, input)`, pola sama `TenantDefaultsPort`/`OutletLookupPort` (PLATFORM-010). Facade: **lock kuota `iam.outlet-quota:<tenant_id>` di dalam facade** (endpoint Owner kelak ikut terlindungi) → cek tenant → cek kuota →
  `INSERT … ON CONFLICT DO NOTHING` → `audit.record(outlet.create, {outletId})` → `outbox.add(OutletCreated@1, {outletId})`. Penolakan = audit `rejected` + exit 1:
  tenant `suspended`/`closed` atau langganan `cancelled` → `TENANT_INACTIVE`; outlet `setup`/`active`/`temporarily_closed` ≥ `outlet_quota` →
  `OUTLET_QUOTA_EXCEEDED` (BR-01-2, `setup` ikut dihitung); `code` sudah dipakai di tenant ini (0 baris) → `OUTLET_CODE_TAKEN`.
- Outlet baru: `status = setup`, `timezone` default `Asia/Jakarta`, `day_cutoff` default `04:00` (ERD §5); `setup → active` hanya lewat pairing
  POS + kasir (G1-3/G1-6). Owner (peran `outlet_id` kosong) otomatis berlaku. Setelan pajak/shift/metode bayar dibuat pendengar (CORE_POS-004).
- **Event `OutletCreated@1`** didaftarkan story ini di `EVENT_REGISTRY` (pemancar `CORE_IAM`); action `outlet.create` (`app`) dan `tenant.resolve` (`sys_fn`) di katalog audit.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** tenant `KOPC` (kuota 1, 0 outlet) **When** `outlet:create --code SNP --name "Kopi C Senopati" --note "onboarding"` **Then** exit 0, stdout `{ok:true, outletId, code:'SNP', status:'setup'}`, outlet `Asia/Jakarta`/`04:00`, 1 audit `tenant.resolve` ok, 1 audit `outlet.create` ok ber-`outlet_id` baru, 1 `OutletCreated@1` ber-`outlet_id` baru | `cli.outlet.create` |
| AC2 | **Given** kuota 1 dan outlet SNP `setup` **When** membuat `KMG` **Then** exit 1 `OUTLET_QUOTA_EXCEEDED`, audit `rejected`, tanpa outlet/event; kuota 2 → berhasil; `--code SNP` lagi → `OUTLET_CODE_TAKEN`; tenant `suspended` → `TENANT_INACTIVE`; `--code snp1` / `--timezone Asia/Tokyo` → exit 2 tanpa audit | `cli.outlet.rejections` |
| AC3 | **Isolasi tenant.** **Given** tenant B punya `SNP` dan 3 outlet **When** A (kuota 1, 0 outlet) membuat `SNP` **Then** berhasil, kuota A tidak terpengaruh B, event/audit ber-`tenant_id` A, outlet A tak terlihat di `withTenant(B)`. `--tenant-code TIDAKADA` → exit 1 `NOT_FOUND`, audit `tenant.resolve` `rejected` ber-UUID nol yang tidak terlihat `withTenant(A)`/`(B)`; resolver dipanggil di luar `platform/provisioning/` → test sumber gagal; `EXECUTE` resolver hanya `app`; policy/GRANT `sys_fn` (`audit_log`, `tenant(id, code)`, `platform_setting` `cli.resolve_max_per_hour`) sesuai katalog | `cli.outlet.tenant-isolation`, `tenant-context-sources.test.ts`, `rls-catalog.int.test.ts` |
| AC4 | **Given** kuota 2, 1 outlet **When** dua `createOutlet` paralel lewat facade langsung (tanpa lock CLI, kode berbeda) **Then** tepat satu berhasil, satu `OUTLET_QUOTA_EXCEEDED` (lock di facade) | `create-outlet.concurrency` |
| AC5 | **Rate-limit.** **Given** `cli.resolve_max_per_hour=10` (non-default) dan 10 audit `tenant.resolve` 1 jam terakhir **When** perintah ke-11 **Then** exit 1 `RATE_LIMITED`, diaudit; 3 sesi paralel di batas → tepat 1 lolos; resolve ok lalu transaksi bisnis gagal (galat dipaksa) → audit `tenant.resolve` tetap ada | `resolve-tenant.rate-limit`, `resolve-tenant.commit-first` |
| AC6 | **Given** `mintTenantContext({tenantId: UUID nol})` **Then** `TenantContextError`; `INSERT platform.tenant` ber-id nol → ditolak CHECK. **Given** `--timezone Asia/Makassar --day-cutoff 05:00` **Then** `CoreIam.outletClock` = `{Asia/Makassar, 05:00}`; facade dengan `day_cutoff` 13:00 (melewati Zod) → ditolak CHECK DB | `tenant-context.nil`, `outlet-clock.facade`, `create-outlet.integrity` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| CLI (Zod strict, `packages/contracts/src/iam/`) | `CreateOutletInputSchema { code: /^[A-Z]{2,6}$/, name: 1–80, timezone: OutletTimezone = 'Asia/Jakarta', dayCutoff: 'HH:MM' 00:00–12:00 = '04:00', npwpd?: 1–30, receiptHeader?: ≤300, receiptFooter?: ≤300 }` + `tenantCode`, `note` |
| Keluaran | `{ ok, code?: 'OUTLET_QUOTA_EXCEEDED' \| 'OUTLET_CODE_TAKEN' \| 'TENANT_INACTIVE' \| 'NOT_FOUND' \| 'RATE_LIMITED', outletId?, status? }` · exit 0/1/2/3 |
| Fungsi SQL · factory | `platform.resolve_tenant_code(p_code) → jsonb` · `forOperator(tenantId)` (hanya `platform/provisioning`) |
| Port · facade · event | `OutletCreatorPort.create(tx, input)` (token DI di `platform/provisioning`, adapter core-iam) → `CoreIam.createOutlet(tx, input) → { ok, code?, outletId? }` · `OutletCreatedV1Schema { outletId, code, name, timezone, dayCutoff }` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.outlet | tulis | tenant (akar outlet) |
| platform.tenant (`code`→`id`, +CHECK id ≠ nol), audit_log (`tenant.resolve` + policy `sys_fn`), platform_setting `cli.resolve_max_per_hour` | baca/tulis lewat fungsi `sys_fn` | platform |
| platform.tenant, subscription | baca (`status`, `outlet_quota`) | platform / tenant |
| platform.audit_log, outbox_event | tulis | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±360 baris non-test) | Migrasi resolver + policy/GRANT `sys_fn` + CHECK + setelan (±100), `forOperator` + pemanggil resolver + cek UUID nol (±45), kontrak + skema event (±40), port `OutletCreatorPort` + adapter core-iam (±20), facade + lock kuota + use case (±90), perintah CLI (±55), action audit (±10), test AC1–6 | `apps/api/drizzle/`, `apps/api/src/platform/provisioning/`, `apps/api/src/platform/tenancy/`, `packages/contracts/src/iam/`, `packages/contracts/src/events/`, `apps/api/src/modules/core-iam/`, `apps/api/src/cli.ts` |
| DevOps (±10 baris) | Runbook onboarding: `provision:tenant` → `outlet:create` | `infra/home-server/README.md` |
| QA | Injeksi lewat `--tenant-code`, enumerasi kode tenant, bajak `search_path` resolver | `tests/security/` |

**Di luar scope:** endpoint/form buat outlet untuk Owner (pasca-pilot), ubah profil outlet (G1-5b), tutup outlet, ubah kuota/status langganan (BP-01.S8), toggle modul (PLATFORM-010).
