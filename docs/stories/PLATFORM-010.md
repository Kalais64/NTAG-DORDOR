# PLATFORM-010 — CLI operator: aktif/nonaktif modul per outlet
**Modul:** lapisan platform (`platform/modules`) + port ke CORE_IAM · **BP:** BP-01.S4; BR-01-3, BR-01-4, BR-01-8
· **Backlog:** G1-11 bagian C4 (FEATURES §5); bagian C3 (izin & batas diskon) tetap di G1-11 · **Estimasi:** ≤0,5 hari agen · **Status:** Approved (#17)
**Dependensi:** CORE_IAM-004 (resolver kode tenant, `forOperator`, pola CLI operator), PLATFORM-009 (matrix, `outlet_module`), PLATFORM-006
(`outbox.add` dengan `outletId` eksplisit), PLATFORM-011 (`audit.record`) · **Dibutuhkan oleh:** story KDS/QR (aktivasi)
**Konteks (≤5):** `CLAUDE.md`, `adr/0002-security-definer-functions.md` (Adendum 1–2), `BP-01`, `ERD.md` §3–5, `CORE_IAM-004.md`.

**User story:** Sebagai operator Seduhin, atas permintaan Owner saya menyalakan atau mematikan modul opsional di satu outlet dengan satu
perintah yang teraudit dan menolak kombinasi yang melanggar matrix, tanpa pernah mengetik `tenant_id`.

## Aturan
- Perintah: `cli.js module:enable|module:disable --tenant-code KOPC --outlet-code SNP --module MOD_KDS --note "…"` dan
  `module:list --tenant-code KOPC [--outlet-code SNP]` (baca saja). `--note` kosong/argumen salah → exit 2 sebelum transaksi, tanpa audit.
- **Tenant** di-resolve lewat resolver + `forOperator` milik CORE_IAM-004 (transaksi resolver sendiri, di-commit lebih dulu; kode tidak
  ditemukan / `RATE_LIMITED` → exit 1). Story ini tidak menambah resolver, factory, maupun setelan baru.
- **Satu transaksi** `withTenant(forOperator)`: `pg_advisory_xact_lock('platform-cli' + tenant_id)` (ADR-002 Ad. 2 butir 6) → outlet dari kode lewat port
  `OutletLookupPort` (diimplementasikan core-iam, RLS) → cek → upsert `outlet_module` → `audit.record` → `outbox.add(…, { outletId })`.
- **Cek (ditolak = audit `rejected` + exit 1, ADR-002 Ad. 1):** modul `available: false` → `MODULE_UNAVAILABLE`; outlet `closed` →
  `OUTLET_CLOSED`; aktifkan sementara target `requires` belum aktif → `MODULE_DEPENDENCY_MISSING`; nonaktifkan sementara ada modul aktif yang
  `requires` modul itu → `MODULE_HAS_DEPENDENTS` (BR-01-3). Outlet tidak ditemukan → `OUTLET_NOT_FOUND`.
- Sudah dalam keadaan diminta → exit 0 `changed=false`, diaudit, tanpa event. Berubah → `OutletModuleEnabled@1`/`Disabled@1`.
  Aktivasi pertama mengisi `config` dari bawaan `configSchema`; nonaktif/aktif ulang tidak mengubah `config`. Data modul tidak dihapus (BR-01-4).
- Audit `module.enable`/`module.disable` (didaftarkan di katalog PLATFORM-011 oleh story ini): `before`/`after` `{enabled}`, `reason` = note,
  `entity_id` = `outlet_module.id`, `outlet_id` eksplisit = outlet target.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** tenant `KOPA` outlet SNP tanpa baris KDS **When** `module:enable --module MOD_KDS` **Then** exit 0, `outlet_module` `enabled=true`, 1 audit `module.enable` ok ber-`outlet_id` SNP, 1 `OutletModuleEnabled@1` ber-`outlet_id` SNP; diulang → exit 0 `changed=false`, tanpa event baru; `module:disable` → `enabled=false`, `OutletModuleDisabled@1`, data KDS tetap | `cli.module.toggle` |
| AC2 | **Given** fixture matrix uji `MOD_X requires MOD_KDS` **When** aktifkan `MOD_X` saat KDS nonaktif **Then** exit 1 `MODULE_DEPENDENCY_MISSING`, audit `rejected`, tidak ada perubahan/event; nonaktifkan KDS saat `MOD_X` aktif → `MODULE_HAS_DEPENDENTS`; `--module MOD_INVENTORY` → `MODULE_UNAVAILABLE`; `--note ""` → exit 2 tanpa audit | `cli.module.rejections` |
| AC3 | **Isolasi tenant.** **Given** tenant A dan B sama-sama punya outlet `SNP` **When** `--tenant-code KOPA --outlet-code SNP` **Then** hanya baris A berubah, audit dan event ber-`tenant_id` A; `--outlet-code` milik B saja → `OUTLET_NOT_FOUND`; `withTenant(B)` tidak melihat `outlet_module` A | `cli.module.tenant-isolation` |
| AC4 | **Given** `module:enable` dan `module:disable` paralel pada tenant yang sama **Then** berjalan berurutan (lock per tenant), audit `before`/`after` konsisten | `cli.module.concurrency` |
| AC5 | **Given** API berjalan **When** CLI mengaktifkan KDS **Then** ModuleGuard API mengizinkan endpoint KDS ≤ `OUTBOX_POLL_MS` + 1 dtk (event terbit lewat poll, cache dibuang lewat `RelayPublished`) | `cli.module.guard-invalidation` |
| AC6 | **Given** staff app terhubung SSE outlet SNP **When** CLI mengaktifkan/menonaktifkan KDS **Then** SSE outlet SNP menerima `OutletModuleEnabled`/`OutletModuleDisabled` dengan ref `{outletId}` saja (tanpa `config`; jenis event sudah membedakan aktif/nonaktif), dan FE memuat ulang seluruh daftar modul outlet lewat `GET /outlets/:id/modules` (invalidate query) sehingga menu KDS muncul/hilang tanpa reload; SSE outlet lain dan tenant lain tidak menerima event ini | `sse.module-toggle` (BE), test hook FE |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| CLI (Zod strict) | `{ tenantCode: TENANT_CODE_PATTERN, outletCode: /^[A-Z]{2,6}$/, module: ModuleCode, note: 1–200 }` → stdout `{ ok, code?, changed, outletModuleId? }` · exit 0/1/2/3 (pola PLATFORM-004) |
| Port | `OutletLookupPort.byCode(tx, code) → { outletId, status } \| null` (token DI, adapter core-iam) |
| Proyeksi SSE | `OutletModuleEnabled@1`/`OutletModuleDisabled@1` → kanal SSE outlet, ref `{ outletId }` (catch-up `?since=<seq>`) · FE: `invalidateQueries(['outlets', outletId, 'modules'])` |
| Kode tolak | `MODULE_UNAVAILABLE`, `MODULE_DEPENDENCY_MISSING`, `MODULE_HAS_DEPENDENTS`, `OUTLET_CLOSED`, `OUTLET_NOT_FOUND` (+ `NOT_FOUND`/`RATE_LIMITED` dari resolver) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.outlet_module | tulis | outlet |
| iam.outlet | baca lewat port | tenant |
| platform.audit_log, outbox_event | tulis | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±190 baris non-test) | Port + adapter core-iam (±30), use case toggle + cek matrix + lock (±90), perintah CLI `module:*` (±60), action audit (±10), test AC1–5 | `apps/api/src/platform/modules/`, `apps/api/src/platform/audit/actions.ts`, `apps/api/src/modules/core-iam/infra/`, `apps/api/src/cli.ts` |
| FE (±30 baris) | Handler SSE `OutletModuleEnabled/Disabled` → refetch `/outlets/:id/modules` (AC6) | `apps/staff/` |
| DevOps (±20 baris) | Runbook perintah `module:*` | `infra/home-server/README.md` |
| QA | Injeksi lewat `--outlet-code`/`--module`, toggle lintas tenant | `tests/security/` |

**Gerbang merge:** PR story ini tidak di-merge sebelum AC4 PLATFORM-009 selesai.

**Di luar scope:** resolver kode tenant + `forOperator` + rate-limit (CORE_IAM-004), izin & batas diskon per peran (G1-11 C3), toggle di
backoffice, isi `config` QR (story QR), data awal modul (handler modulnya).
