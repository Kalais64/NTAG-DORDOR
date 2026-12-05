# CORE_IAM-004 — Buat outlet (kuota langganan, status `setup`, `OutletCreated`) lewat CLI operator
**Modul:** CORE_IAM (facade `CoreIam.createOutlet`) + CLI (`apps/api/src/cli.ts`) · **BP:** BP-01.S2; BR-01-1, BR-01-2, BR-01-8 · **Backlog:** G1-1
· **Estimasi:** ≤0,5 hari agen · **Status:** Draft (review)
**Dependensi:** PLATFORM-010 (`forOperator`, resolver, pola CLI), PLATFORM-006 (`outbox.add`), PLATFORM-009 (skema `OutletCreated@1`) ·
**Dibutuhkan oleh:** CORE_POS-004 (G1-4), G1-2/G1-6 (outlet pertama), G1-3 (pairing)
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `ERD.md` §3–5, `adr/0002-security-definer-functions.md` (Adendum 2), `PLATFORM-010.md`.

**User story:** Sebagai operator Seduhin saat onboarding, saya membuat outlet kafe pilot dengan satu perintah teraudit yang menghormati
kuota langganan, agar saat Owner pertama kali login, outletnya sudah ada lengkap dengan setelan bawaan.

## Aturan
- Fase 1 outlet dibuat operator atas permintaan Owner (jarang, FEATURES §5 prinsip CLI); facade `CoreIam.createOutlet(tx, input)` menerima
  `tx` sehingga endpoint Owner kelak memakai use case yang sama. Owner (peran `outlet_id` kosong) otomatis berlaku di outlet baru.
- Perintah: `cli.js outlet:create --tenant-code KOPA --code SNP --name "Kopi A Senopati" [--timezone Asia/Jakarta] [--day-cutoff 04:00]
  [--npwpd …] [--receipt-header …] [--receipt-footer …] --note "…"`. Argumen tak valid atau `--note` kosong → exit 2 sebelum transaksi, tanpa audit.
- Satu transaksi `withTenant(forOperator)` + lock `platform-cli` per tenant (PLATFORM-010): cek tenant → cek kuota → `INSERT … ON CONFLICT DO
  NOTHING` → audit `outlet.create` → `outbox.add(OutletCreated@1)`. Penolakan bisnis = audit `rejected` + exit 1:
  - tenant `suspended`/`closed` atau langganan `cancelled` → `TENANT_INACTIVE`;
  - jumlah outlet berstatus `setup`/`active`/`temporarily_closed` ≥ `subscription.outlet_quota` → `OUTLET_QUOTA_EXCEEDED` (BR-01-2; outlet
    `setup` ikut dihitung agar kuota tidak dilewati lewat outlet yang belum aktif);
  - `code` sudah dipakai di tenant ini (0 baris) → `OUTLET_CODE_TAKEN`.
- Outlet baru: `status = setup`, `timezone` default `Asia/Jakarta`, `day_cutoff` default `04:00` (ERD §5), `first_pos_paired_at` kosong.
  `setup → active` tetap hanya lewat pairing POS + kasir (BR-01-2, G1-3/G1-6).
- Audit `outlet.create`: `after` = atribut outlet, `reason` = note, `actor_label=platform-cli`. Setelan pajak/shift/metode bayar dibuat
  pendengar `OutletCreated` (CORE_POS-004), bukan di sini (core-iam akar, tidak memanggil core-pos/core-shift).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** tenant `KOPC` hasil provisioning (kuota 1, 0 outlet) **When** `outlet:create --code SNP --name "Kopi C Senopati" --note "onboarding"` **Then** exit 0, stdout `{ok:true, outletId, code:'SNP', status:'setup'}`, outlet `Asia/Jakarta`/`04:00`, 1 audit `outlet.create` ok, 1 `OutletCreated@1` ber-`outlet_id` baru | `cli.outlet.create` |
| AC2 | **Given** kuota 1 dan outlet SNP `setup` **When** membuat `KMG` **Then** exit 1 `OUTLET_QUOTA_EXCEEDED`, audit `rejected`, tanpa outlet/event; kuota dinaikkan ke 2 → berhasil; `--code SNP` lagi → `OUTLET_CODE_TAKEN`; tenant `suspended` → `TENANT_INACTIVE`; `--code snp1` atau `--timezone Asia/Tokyo` → exit 2 tanpa audit | `cli.outlet.rejections` |
| AC3 | **Isolasi tenant.** **Given** tenant B punya outlet `SNP` dan 3 outlet **When** tenant A (kuota 1, 0 outlet) membuat `SNP` **Then** berhasil (kode unik per tenant), kuota A tidak terpengaruh outlet B; outlet A tidak terlihat di `withTenant(B)`; event dan audit ber-`tenant_id` A | `cli.outlet.tenant-isolation` |
| AC4 | **Given** kuota 2, 1 outlet **When** dua `outlet:create` paralel (kode berbeda) **Then** tepat satu berhasil, satu `OUTLET_QUOTA_EXCEEDED` (lock per tenant) | `cli.outlet.concurrency` |
| AC5 | **Given** outlet dibuat dengan `--timezone Asia/Makassar --day-cutoff 05:00` **When** `CoreIam.outletClock(tx, outletId)` **Then** `{timezone: 'Asia/Makassar', dayCutoff: '05:00'}`; facade dipanggil langsung (melewati Zod) dengan `day_cutoff` 13:00 → ditolak CHECK DB, tanpa baris | `outlet-clock.facade` (diperluas), `create-outlet.integrity` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| CLI (Zod strict, `packages/contracts/src/iam/`) | `CreateOutletInputSchema { code: /^[A-Z]{2,6}$/, name: 1–80, timezone: OutletTimezone = 'Asia/Jakarta', dayCutoff: 'HH:MM' 00:00–12:00 = '04:00', npwpd?: 1–30, receiptHeader?: ≤300, receiptFooter?: ≤300 }` + `tenantCode`, `note` |
| Keluaran | `{ ok, code?: 'OUTLET_QUOTA_EXCEEDED' \| 'OUTLET_CODE_TAKEN' \| 'TENANT_INACTIVE' \| 'NOT_FOUND' \| 'RATE_LIMITED', outletId?, status? }` |
| Facade `core-iam/index.ts` | `CoreIam.createOutlet(tx, input) → { ok, code?, outletId? }` |
| Event | `OutletCreated@1 { outletId, code, name, timezone, dayCutoff }` (skema dari PLATFORM-009) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.outlet | tulis | tenant (akar outlet) |
| platform.tenant, subscription | baca (`status`, `outlet_quota`) | platform / tenant |
| platform.audit_log, outbox_event | tulis | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±200 baris non-test) | Kontrak (±30), use case + facade (±100), perintah CLI (±60), daftar action audit (±5), test AC1–5 | `packages/contracts/src/iam/`, `apps/api/src/modules/core-iam/`, `apps/api/src/cli.ts` |
| DevOps (±10 baris) | Runbook onboarding: `provision:tenant` → `outlet:create` | `infra/home-server/README.md` |
| FE | — (profil outlet diubah di halaman setelan G1-5b) | — |

**Di luar scope:** endpoint/form buat outlet untuk Owner (pasca-pilot), ubah profil outlet (G1-5b), tutup outlet, ubah kuota/status langganan (BP-01.S8).
