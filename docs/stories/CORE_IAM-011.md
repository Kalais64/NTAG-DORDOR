# CORE_IAM-011 — Izin override & batas diskon per peran (CLI C3)
**Modul:** CORE_IAM (+ registry izin core-pos) · **BP:** BP-01.S5, BP-04.S4; BR-01-6, BR-04-5 · **Backlog:** sisa G1-11 C3 + prasyarat F1-POS-2 (P1) · **Estimasi:** 1 hari agen (1 PR BE) · **Status:** Ready
**Dependensi:** PLATFORM-010 (pola CLI operator `--tenant-code` + `forOperator` + advisory lock + `--note`), CORE_IAM-001/002 (registry izin, `roles:sync`), CORE_IAM-004 (resolver kode tenant), PLATFORM-011 (audit) · **Dibutuhkan oleh:** CORE_IAM-012 (izin & batas approver), CORE_POS-008
**Konteks (≤5):** `CLAUDE.md`, `BP-04` (BR-04-5), `ERD.md` §4–5, `CORE_IAM-002.md`, `PLATFORM-010.md`.

**User story:** Sebagai Owner (lewat operator Seduhin) saya mengatur batas diskon manual dan izin override diskon per peran, agar
kasir hanya memberi potongan sesuai wewenangnya dan POS tahu siapa yang boleh menyetujui potongan di atas batas.

## Aturan
- **Izin:** `core-pos` mendaftarkan `pos.discount.override` di `PERMISSION` + `MODULE_DEFAULT_PERMISSIONS` (bawaan `owner`,
  `manager`; kode peran dari `default-roles.ts`). Registry & testnya mengikuti CORE_IAM-002 (izin wajib terdaftar).
- **Batas di sesi & daftar staf:** `POST /auth/pin` menambah `user.manualDiscountLimitBp` (0..10000, dari
  `iam.role.manual_discount_limit_bp`). `GET /pos/staff` menambah `canOverrideDiscount: boolean` per staf (peran memegang izin di
  outlet perangkat) = sumber dialog "pilih atasan". Facade `CoreIam.manualDiscountLimitBp(tx, userId, outletId)` selalu membaca DB
  (bukan token), dipakai CORE_IAM-012 dan CORE_POS-008.
- **CLI operator (pola PLATFORM-010):** `role:list`, `role:set-discount-limit --role <kode> --limit-bp <0..10000>`,
  `role:grant-permission`, `role:revoke-permission`; semua `--tenant-code` + `--note` wajib `singleLineText(200)`, satu transaksi
  `withTenant(forOperator)` + `pg_advisory_xact_lock('platform-cli' + tenant_id)`. Peran `owner` tidak dapat dicabut izinnya maupun
  diubah batas diskonnya (`role:set-discount-limit --role owner`) → exit 1 `OWNER_ROLE_IMMUTABLE` + audit `rejected`; batas owner
  tetap 10000 dari seed (`default-roles.ts:16`), dan `roles:sync` (`sync-system-roles.ts`, `onConflictDoNothing`) tidak menimpa batas
  peran yang sudah ada; izin wajib terdaftar; pencabutan tidak menghapus `role_default_grant` (`roles:sync`
  tidak mengembalikannya). Audit `iam.role.discount_limit_update`, `iam.role.permission_grant/revoke` (before/after).
- **Runbook rilis:** tenant yang sudah ada menjalankan `cli.js roles:sync --tenant-code <X> --note "…"` agar izin baru masuk.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **CLI C3.** **Given** tenant `KOPA` **When** `role:set-discount-limit --role kasir --limit-bp 1000 --note "…"` **Then** exit 0, batas tersimpan, audit `iam.role.discount_limit_update`; `role:revoke-permission --role manager --permission pos.discount.override` → dicabut + audit, `roles:sync` tidak mengembalikannya; cabut izin `owner` atau `role:set-discount-limit --role owner` → exit 1 `OWNER_ROLE_IMMUTABLE` + audit `rejected`, batas owner tetap 10000; `--note` kosong/baris baru, `--limit-bp 10001`, izin tak terdaftar → exit 2 tanpa audit | `cli.role.discount-limit`, `cli.role.permissions` |
| AC2 | **Given** Sari (`kasir`, 0%) login PIN **Then** `/auth/pin` `manualDiscountLimitBp: 0`; `GET /pos/staff` → Mila (`manager`) `canOverrideDiscount: true`, Sari & Bima false; setelah AC1 revoke → Mila false; facade membaca nilai terbaru tanpa login ulang | `pin-login.discount-limit`, `pos-staff.can-override` |
| AC3 | **Isolasi tenant (CLI).** **Given** tenant A `KOPA` & B **When** `role:*` dengan `--tenant-code KOPA` **Then** peran & izin B tidak berubah; `--tenant-code` tak dikenal → exit 2 tanpa audit; `GET /pos/staff` perangkat A tidak memuat staf B | `cli.role.tenant-isolation` |

## Sketsa kontrak (`packages/contracts/src/iam/`) & data
| Bagian | Bentuk |
|---|---|
| `PERMISSION` · `/auth/pin` · `/pos/staff` | `posDiscountOverride` · `user.manualDiscountLimitBp: z.int().min(0).max(10000)` · `staff[i].canOverrideDiscount: z.boolean()` |
| Facade `CoreIam` | `manualDiscountLimitBp(tx, userId, outletId) → number` |
| Data | baca/tulis `iam.role`, `role_permission`, `role_default_grant` · baca `user`, `user_outlet_role` · `platform.audit_log` |

## Pembagian tugas (M4: ≤±400 non-test)
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±200) | Izin + registry + test registry, `manualDiscountLimitBp` (`/auth/pin`, facade), `canOverrideDiscount`, CLI `role:*` + audit, test AC1–3. **Diserialkan** dengan PR lain yang menyentuh `packages/contracts/src/iam/permission.ts` + `apps/api/src/permission-registry.test.ts` (D2.3) | `packages/contracts/src/iam/`, `apps/api/src/modules/core-iam/`, `core-pos/domain/default-permissions.ts`, `apps/api/src/permission-registry*.ts`, `platform/audit/actions.ts`, `cli.ts` |
| FE · DevOps · QA | FE: — (dialog di CORE_POS-008) · DevOps: runbook `role:*` + `roles:sync` tenant lama · QA: CLI lintas tenant | `infra/home-server/README.md`, `tests/security/` |

**Riset:** Moka *PIN Access* per hak "Apply Discounts" ([Moka PIN](https://help.mokapos.com/cara-mengatur-pin-untuk-akses-karyawan)); Majoo otorisasi PIN atasan untuk komplimen/diskon khusus ([Majoo](https://majoo.id/panduan-pengguna/detail/306)).
**Di luar scope:** PIN override & grant sekali pakai (CORE_IAM-012), editor peran backoffice (B12).
