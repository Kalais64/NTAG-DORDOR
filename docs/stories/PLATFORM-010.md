# PLATFORM-010 — CLI operator: aktif/nonaktif modul per outlet + resolver kode tenant
**Modul:** lapisan platform (`platform/provisioning`, `platform/modules`) + port ke CORE_IAM · **BP:** BP-01.S4; BR-01-3, BR-01-4, BR-01-8
· **Backlog:** G1-11 bagian C4 (FEATURES §5); bagian C3 (izin & batas diskon) tetap di G1-11 · **Estimasi:** ≤1 hari agen · **Status:** Draft (review)
**Dependensi:** PLATFORM-009 (matrix, `outlet_module`), PLATFORM-004 (pola CLI + `sys_fn`), PLATFORM-006 (`outbox.add`) · **Dibutuhkan oleh:**
CORE_IAM-004, G1-9, G1-11 (resolver + factory), story KDS/QR (aktivasi)
**Konteks (≤5):** `CLAUDE.md`, `adr/0002-security-definer-functions.md` (Adendum 1–2), `BP-01`, `ERD.md` §3–5, `PLATFORM-009.md`.

**User story:** Sebagai operator Seduhin, atas permintaan Owner saya menyalakan atau mematikan modul opsional di satu outlet dengan satu
perintah yang teraudit dan menolak kombinasi yang melanggar matrix, tanpa pernah mengetik `tenant_id`.

## Aturan
- Perintah: `cli.js module:enable|module:disable --tenant-code KOPC --outlet-code SNP --module MOD_KDS --note "…"` dan
  `module:list --tenant-code KOPC [--outlet-code SNP]` (baca saja). `--note` kosong/argumen salah → exit 2 sebelum transaksi, tanpa audit.
- **Resolver (ADR-002 Ad. 2):** fungsi `sys_fn` `platform.resolve_tenant_code(p_code text) → jsonb {ok, tenantId?, code?}`: advisory lock per
  action → rate-limit dari `audit_log` (`cli.resolve_max_per_hour`, default 60, rentang 10–600, setelan platform) → cari `code` → audit
  `tenant.resolve` (`actor_label=platform-cli`; tidak ditemukan → `result=rejected`, `tenant_id` = UUID nol, baris yang tidak terlihat tenant mana pun).
  `search_path` terkunci, `EXECUTE` hanya `app`, hanya `platform/provisioning/` yang memanggil (test sumber pola `MINT_ALLOWED`).
- Factory `forOperator(tenantId)` di `platform/provisioning` membangun `TenantContext` hanya dari keluaran resolver (masuk daftar `MINT_ALLOWED`).
  Fondasi ini dipakai ulang `outlet:create` (CORE_IAM-004), reset kata sandi (G1-9), dan izin peran (G1-11).
- **Satu transaksi** `withTenant(forOperator)`: `pg_advisory_xact_lock('platform-cli' + tenant_id)` → outlet dari kode lewat port
  `OutletLookupPort` (diimplementasikan core-iam, RLS) → cek → upsert `outlet_module` → audit → `outbox.add`.
- **Cek (ditolak = audit `rejected` + exit 1, ADR-002 Ad. 1):** modul `available: false` → `MODULE_UNAVAILABLE`; outlet `closed` →
  `OUTLET_CLOSED`; aktifkan sementara target `requires` belum aktif → `MODULE_DEPENDENCY_MISSING`; nonaktifkan sementara ada modul aktif yang
  `requires` modul itu → `MODULE_HAS_DEPENDENTS` (BR-01-3). Outlet tidak ditemukan → `OUTLET_NOT_FOUND`.
- Sudah dalam keadaan diminta → exit 0 `changed=false`, diaudit, tanpa event. Berubah → `OutletModuleEnabled@1`/`Disabled@1`.
  Aktivasi pertama mengisi `config` dari bawaan `configSchema`; nonaktif/aktif ulang tidak mengubah `config`. Data modul tidak dihapus (BR-01-4).
- Audit `module.enable`/`module.disable`: `before`/`after` `{enabled}`, `reason` = note, `entity_id` = `outlet_module.id`.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** tenant `KOPA` outlet SNP tanpa baris KDS **When** `module:enable --module MOD_KDS` **Then** exit 0, `outlet_module` `enabled=true`, 1 audit `module.enable` ok, 1 audit `tenant.resolve` ok, 1 `OutletModuleEnabled@1`; diulang → exit 0 `changed=false`, tanpa event baru; `module:disable` → `enabled=false`, `OutletModuleDisabled@1`, data KDS tetap | `cli.module.toggle` |
| AC2 | **Given** fixture matrix uji `MOD_X requires MOD_KDS` **When** aktifkan `MOD_X` saat KDS nonaktif **Then** exit 1 `MODULE_DEPENDENCY_MISSING`, audit `rejected`, tidak ada perubahan/event; nonaktifkan KDS saat `MOD_X` aktif → `MODULE_HAS_DEPENDENTS`; `--module MOD_INVENTORY` → `MODULE_UNAVAILABLE`; `--note ""` → exit 2 tanpa audit | `cli.module.rejections` |
| AC3 | **Isolasi tenant.** **Given** tenant A dan B sama-sama punya outlet `SNP` **When** `--tenant-code KOPA --outlet-code SNP` **Then** hanya baris A berubah; `--tenant-code TIDAKADA` → exit 1, audit `tenant.resolve` `rejected` ber-`tenant_id` nol yang tidak terlihat di `withTenant(A)`/`(B)`; resolver dipanggil dari luar `platform/provisioning/` → test sumber gagal; `EXECUTE` resolver hanya `app` | `cli.module.tenant-isolation`, `tenant-context-sources.test.ts`, `rls-catalog.int.test.ts` |
| AC4 | **Given** `cli.resolve_max_per_hour=10` (non-default) dan 10 audit `tenant.resolve` 1 jam terakhir **When** perintah ke-11 **Then** exit 1 `RATE_LIMITED`, diaudit; 3 sesi paralel di batas → tepat 1 lolos (advisory lock) | `resolve-tenant.rate-limit` |
| AC5 | **Given** `module:enable` dan `module:disable` paralel pada tenant yang sama **Then** berjalan berurutan (lock per tenant), audit `before`/`after` konsisten; **Given** API berjalan **When** CLI mengaktifkan KDS **Then** ModuleGuard API mengizinkan endpoint KDS ≤ `OUTBOX_POLL_MS` + 1 dtk | `cli.module.concurrency`, `cli.module.guard-invalidation` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| CLI (Zod strict) | `{ tenantCode: TENANT_CODE_PATTERN, outletCode: /^[A-Z]{2,6}$/, module: ModuleCode, note: 1–200 }` → stdout `{ ok, code?, changed, outletModuleId? }` · exit 0/1/2/3 (pola PLATFORM-004) |
| Fungsi SQL | `platform.resolve_tenant_code(p_code text) → jsonb { ok, tenantId?, code? }` · kode tolak `NOT_FOUND`, `RATE_LIMITED` |
| Port | `OutletLookupPort.byCode(tx, code) → { outletId, status } \| null` (token DI, adapter core-iam) |
| Factory | `forOperator(tenantId)` (hanya `platform/provisioning`) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.outlet_module | tulis | outlet |
| platform.tenant (`code`→`id`), audit_log (`tenant.resolve`, rate-limit), platform_setting `cli.resolve_max_per_hour` | baca/tulis lewat fungsi `sys_fn` | platform |
| iam.outlet | baca lewat port | tenant |
| platform.audit_log, outbox_event | tulis | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±330 baris non-test) | Migrasi fungsi resolver + policy/GRANT `sys_fn` + setelan (±100), `forOperator` + pemanggil resolver (±40), port + adapter core-iam (±30), use case toggle + cek matrix (±90), perintah CLI `module:*` (±70), test AC1–5 | `apps/api/drizzle/`, `apps/api/src/platform/provisioning/`, `apps/api/src/platform/modules/`, `apps/api/src/modules/core-iam/infra/`, `apps/api/src/cli.ts` |
| DevOps (±20 baris) | Runbook perintah `module:*` | `infra/home-server/README.md` |
| QA | Injeksi lewat `--tenant-code`, enumerasi kode tenant, bajak `search_path` resolver | `tests/security/` |

**Di luar scope:** izin & batas diskon per peran (G1-11 C3), toggle di backoffice, isi `config` QR (story QR), data awal modul (handler modulnya).
