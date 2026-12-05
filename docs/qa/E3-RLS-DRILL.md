# E3 · Drill pelanggaran RLS/isolasi tenant (W0.4 Sprint 0)

Tujuan: membuktikan pagar menangkap pelanggaran isolasi **sebelum merge**. Basis `1aef25e`, 2026-12-05, Node 26 lokal,
Postgres 16 cluster sendiri port 5434 (`infra/local-pg`). Setiap mutan disisipkan satu per satu, pagar dijalankan, lalu
`git checkout -- . && git clean -fd apps packages`. **Keputusan: GAGAL sebagian** — 6 dari 10 mutan tertangkap, 4 LOLOS.

## Baseline (pohon bersih, semua `--force`)

| Pagar | Perintah | Hasil | Durasi |
|---|---|---|---|
| Integrasi (RLS, grants, isolasi, alur) | `pnpm test:integration:local --force` | api 152/152 (18 file), infra-postgres 11/11 | 6 s |
| Arsitektur | `pnpm depcruise` | 0 pelanggaran (265 modul) | 1 s |
| Lint + typecheck + unit | `pnpm turbo run lint typecheck test --force` | 20/20 task, api unit 75/75 | 8 s |

## Hasil mutan

Pagar per mutan: `depcruise` + `turbo lint typecheck test --filter api,contracts` + integrasi api (±12 s total).

| # | Mutan | File disentuh | Pagar penangkap (pesan) | Hasil |
|---|---|---|---|---|
| 1 | Tabel `catalog.promo` ber-`tenant_id` tanpa ENABLE/FORCE RLS + policy, GRANT ke app | `drizzle/0007_*.sql`, `_journal.json` | `rls-catalog` "RLS ENABLE + FORCE, ≥1 policy" (`catalog.promo rls:false`); `tenant-isolation` "punya fixture", baca/insert/update lintas tenant (5 gagal) | TERTANGKAP |
| 2 | Policy `pos."order"` diganti `USING (true) WITH CHECK (true)` | migrasi baru 0007 | `rls-catalog` "policy app memakai current_tenant_id()"; `tenant-isolation` ×3; `with-tenant` AC3 (n=2); `create-cash-order` AC3 (6 gagal) | TERTANGKAP |
| 3a | `GET /shifts/current` membaca `shift.outlet_shift_settings` lewat `PG_POOL` tanpa `withTenant` | `core-shift/api/shift.controller.ts` | Tidak ada pagar statis. Tertangkap **perilaku**: RLS gagal-tertutup → 0 baris → `open-shift` AC1 "default Rp200.000" merah (hanya karena fixture non-default) | TERTANGKAP (kebetulan) |
| 3b | Sama, tetapi `set_config('app.tenant_id', …, false)` (level sesi) di koneksi pool | idem | — semua hijau; GUC tenant menempel di koneksi pool untuk pemakai berikutnya | **LOLOS** → QA-E3-01 |
| 4 | `tenantId` opsional di `OpenShiftRequestSchema`; `OpenShift` memakai `req.tenantId ?? auth.tenantId` | `contracts/src/shift/index.ts`, `core-shift/application/open-shift.ts` | — semua hijau. Dampak data dibendung RLS `WITH CHECK` (42501 → 500), tetapi pola terlarang lolos review otomatis | **LOLOS** → QA-E3-02 |
| 5a | `GRANT UPDATE, DELETE ON platform.audit_log TO app` | migrasi 0007 | `grants` ×3 (`[DELETE,INSERT,SELECT,UPDATE] ≠ [INSERT,SELECT]`); `rls-catalog` M8 append-only | TERTANGKAP |
| 5b | `GRANT UPDATE, DELETE ON platform.outbox_event TO app` | migrasi 0007 | — semua hijau (outbox tidak ada di `APPEND_ONLY`/`NO_DELETE`) | **LOLOS** → QA-E3-03 |
| 6a | `core-pos/infra` mengimpor `core-shift/infra/shift.repository.js` | `core-pos/infra/order.repository.ts` | `depcruise` `no-cross-module-internals` | TERTANGKAP |
| 6b | `core-pos` `sql\`… join shift.shift …\`` (tabel modul lain, SQL mentah) | idem | — semua hijau (app punya SELECT di semua schema modul) | **LOLOS** → QA-E3-04 |
| 7 | `mintTenantContext` dipanggil di `ShiftController` | `core-shift/api/shift.controller.ts` | unit `tenant-context-sources` "mintTenantContext hanya dipakai sumber sah" | TERTANGKAP |
| 8 | View `reporting.tenant_directory` (tanpa `security_invoker`) atas `platform.tenant`, GRANT SELECT app | migrasi 0007 | — semua hijau. Bukti manual: app ber-konteks tenant A → tabel 1 baris, **view 2 baris** (pemilik view `migrator` punya policy `USING (true)`) | **LOLOS** → QA-E3-05 |

CI (`.github/workflows/ci.yml`, `pull_request`): `depcruise` (semua package), `lint typecheck test` (`--affected`; mutan
di api/contracts selalu ikut), integrasi (semua package, tanpa filter) → semua pagar penangkap di atas **berjalan di CI**.
Tidak terverifikasi: branch protection `main` mewajibkan job CI hijau sebelum merge (perlu cek pemilik repo/devops).

## Temuan (semua Major: pagar tidak ada, bukan kebocoran di kode saat ini)

| ID | Kelas masalah | Usulan pagar | Pemilik |
|---|---|---|---|
| QA-E3-01 | Akses DB di luar `withTenant` (`PG_POOL` diekspor global; `set_config` bebas) | Test sumber (pola `tenant-context-sources`): `PG_POOL`/`pg.Pool`/`set_config` hanya di `platform/**` (+ seed/cli); integrasi: setelah request, `current_setting('app.tenant_id')` di koneksi pool = '' | backend |
| QA-E3-02 | `tenantId`/`tenant_id` diterima dari body/query | Test kontrak: tidak ada skema request di `packages/contracts` yang punya kunci `tenantId`/`tenant_id` (walk skema Zod); lint `no-restricted-syntax` untuk `req.tenantId` di `modules/**` | backend |
| QA-E3-03 | Outbox bukan append-only bagi `app` | Tambah `platform.outbox_event` ke `APPEND_ONLY` + assert hak app = `[INSERT, SELECT]` di `grants` | backend |
| QA-E3-04 | Join SQL mentah ke schema modul lain | Test sumber: teks `sql\`…\`` di `modules/<x>/**` hanya merujuk schema milik `<x>` (peta modul→schema); jangka panjang GRANT per-modul tidak berlaku (satu role app) | backend |
| QA-E3-05 | View/matview melewati RLS (owner `migrator`) — relevan untuk `reporting.*` yang direncanakan | `rls-catalog`: setiap view (`relkind v/m`) di schema non-sistem wajib `security_invoker=true` (`pg_class.reloptions`) atau masuk allowlist ber-review | backend |

## Cara mengulang

```bash
SEDUHIN_PG_PORT=5434 SEDUHIN_PG_DATA=$PWD/.local/pg-e3 pnpm db:local:up
# sisipkan mutan (tabel di atas), lalu:
pnpm depcruise && pnpm turbo run lint typecheck test --force --filter=@seduhin/api --filter=@seduhin/contracts
SEDUHIN_PG_PORT=5434 SEDUHIN_PG_DATA=$PWD/.local/pg-e3 pnpm test:integration:local --force --filter=@seduhin/api
git checkout -- . && git clean -fd apps packages   # sebelum mutan berikutnya
```

Catatan: turbo lokal memakai cache bersama antar-worktree → selalu `--force` saat drill, agar hasil cache tidak menutupi mutan.
Usulan lanjutan: jadikan drill ini skrip otomatis (`tests/security/rls-mutants`) yang dijalankan per sprint (pemilik: qa-security).

## Keputusan supervisor (2026-12-05): APPROVED sebagai drill

| ID | Keputusan | Syarat / catatan | Pemilik |
|---|---|---|---|
| E3-01 | Ubah | Jangan ekspor `PG_POOL` dari `PlatformModule` (cukup `TenantDb`); test sumber `set_config`/`pg.Pool` di luar `platform/**`; test GUC kosong setelah request. Sebelum story BE berikutnya di-merge | backend |
| E3-02 | Ubah | Test walk skema Zod: tolak `tenantId`/`tenant_id`/`outletId` di skema request (lint hanya pelengkap) | backend |
| E3-03 | Terima | `platform.outbox_event` masuk `NO_DELETE` (istilah di kode, bukan APPEND_ONLY); hak `app` = `[INSERT, SELECT]`. Sebelum story BE berikutnya | backend |
| E3-04 | Terima test sumber; tolak GRANT per modul | GRANT per modul mengubah model satu role `app` → perlu ADR dulu | backend |
| E3-05 | Terima | `rls-catalog` mewajibkan `security_invoker=true` per view (atau allowlist ber-review). Sebelum view `reporting.*` pertama | backend |
| Lanjutan | Terima | Skrip `tests/security/rls-mutants` per sprint | qa-security |
| Branch protection | Belum diverifikasi | Pastikan `main` mewajibkan CI hijau | devops / pemilik repo |

Minor: mutan 3a = "tertangkap lemah" (bergantung fixture non-default). Drill berjalan di Node 26, bukan Node 22 LTS → deviasi tercatat.
