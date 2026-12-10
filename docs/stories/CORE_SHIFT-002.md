# CORE_SHIFT-002 — Setelan shift & kas outlet (kas awal, toleransi selisih, batas kas keluar, hitung buta, jeda tutup hari)
**Modul:** CORE_SHIFT · **BP:** BP-01.S3, BP-03.S2/S4/S7, BP-09.S2; BR-01-8, BR-03-3, BR-03-5, BR-03-6, BR-03-7, BR-09-2 · **Backlog:** G1-5d
(dari G1-5b, dipecah 8 Des) · **Estimasi:** ≤0,5 hari agen · **Status:** Draft (re-review)
**Dependensi:** CORE_IAM-010 (`@PermissionScope({scope:'outlet'})`, izin baca `iam.outlet.settings.view`), CORE_SHIFT-001, CORE_POS-004 (baris bawaan `outlet_shift_settings`), CORE_POS-005 (kerangka halaman), CORE_IAM-005,
CORE_IAM-002 (registry izin), PLATFORM-011 · **Dibutuhkan oleh:** F1-SH (kas keluar, tutup shift), job tutup hari BR-09-2
**Konteks (≤5):** `CLAUDE.md`, `BP-03`, `ERD.md` §4–5, `CORE_SHIFT-001.md`, `CORE_POS-005.md`.

**User story:** Sebagai Owner, saya mengatur kas awal default, toleransi selisih kas, batas kas keluar tanpa persetujuan, hitung buta saat
tutup shift, dan jeda tutup hari otomatis, agar aturan kas outlet sesuai kebiasaan kafe saya.

## Aturan
- Bagian "Shift & kas" (berkas `features/outlet-settings/sections/`, kerangka CORE_POS-005). Bearer backoffice, kedua route
  `{scope:'outlet', outletParam:'outletId'}` (CORE_IAM-010); `PUT` butuh izin baru `shift.settings.manage` (bawaan **Owner saja**, registry
  core-shift; Manager hanya bila operator menambahkannya lewat G1-11); `GET` butuh `iam.outlet.settings.view` (bawaan Owner & Manager),
  `canEdit` = memegang `shift.settings.manage` di outlet itu.
- `PUT` mengirim seluruh setelan; rentang = Katalog setelan ERD §5 (satu sumber): `defaultOpeningFloat`, `cashVarianceTolerance`,
  `cashOutApprovalLimit` Rupiah, `blindClose` bool, `dayAutoCloseDelayMinutes` menit. Di luar rentang → 400.
- **Kapan berlaku:** kas awal default untuk shift yang dibuka berikutnya (shift `open` tetap dengan kas awal tercatatnya); toleransi, batas
  kas keluar, dan hitung buta dibaca saat aksinya terjadi (kas keluar / tutup shift, F1-SH); jeda tutup hari untuk evaluasi job berikutnya.
- Satu transaksi: update + audit `shift.settings.update` (before/after). Isi sama → 200 tanpa audit. Tanpa event outbox: POS mengambil
  setelan lewat ETag snapshot (ADR-003 #2).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** setelan bawaan A·SNP, Rina (Owner) **When** `PUT` kas awal Rp200.000, toleransi Rp5.000, batas kas keluar Rp50.000, hitung buta false, jeda 30 mnt **Then** 200 + 1 audit before/after; shift SNP berikutnya (CORE_SHIFT-001) terisi kas awal default Rp200.000; PUT isi sama → 200 tanpa audit | `shift-settings.update` |
| AC2 | **When** toleransi −1, batas Rp100.000.001, atau jeda 400 mnt → 400; field kurang → 400 (strict) | `shift-settings.validation` |
| AC3 | **Izin & isolasi tenant.** **Given** Mila (Manager SNP) **Then** GET SNP 200 `canEdit` false, PUT → 403; GET KMG → 403; `iam.outlet.settings.view` Mila dicabut operator → GET SNP 403; token PIN → 401; Rina (A) PUT outlet B·SNP → 404, B tidak berubah; audit ber-`tenant_id` A | `shift-settings.authz`, `shift-settings.tenant-isolation` |
| AC4 | **Given** bagian "Shift & kas" di Chrome Android (tablet + HP) dan Safari iPad **Then** input Rupiah berformat ribuan (Rp200.000), sakelar hitung buta dengan penjelasan singkat, keterangan "Berlaku untuk shift berikutnya", Manager hanya-baca. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-shift-settings.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/shift/settings.ts`) · Bearer backoffice
| Endpoint | Request (Zod strict) | Respons |
|---|---|---|
| `GET /outlets/{outletId}/shift-settings` · izin `iam.outlet.settings.view` | — | `{ settings, canEdit }` · 403 · 404 |
| `PUT /outlets/{outletId}/shift-settings` · izin `shift.settings.manage` | `{ defaultOpeningFloat, cashVarianceTolerance, cashOutApprovalLimit: Rupiah 0–100.000.000, blindClose: bool, dayAutoCloseDelayMinutes: int 0–360 }` (batas = Katalog setelan ERD §5) | 200 `{ settings }` · 400 · 403 · 404 |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| shift.outlet_shift_settings | baca / tulis | outlet |
| iam.role_default_grant, role_permission (registry: `shift.settings.manage`) | tulis lewat `syncSystemRoles` | tenant |
| platform.audit_log | tulis | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±120 baris non-test) | Kontrak (±20), use case get/put + audit (±60), controller + izin + registry core-shift + matriks test registry (±30), test AC1–3 | `packages/contracts/src/shift/`, `packages/contracts/src/iam/permission.ts`, `apps/api/src/modules/core-shift/`, `apps/api/src/permission-registry.test.ts` (diserialkan: satu PR penambah izin per waktu) |
| FE · PR 2 (±150 baris non-test) | Berkas bagian "Shift & kas" + input Rupiah (didaftarkan otomatis ke kerangka CORE_POS-005, tanpa menyentuh route), MSW, smoke AC4 | `apps/staff/src/features/outlet-settings/sections/`, `apps/staff/src/mocks/` |
| QA | Manipulasi `outletId`, nilai di luar rentang lewat API langsung | `tests/security/` |

**Di luar scope:** kas masuk/keluar & tutup shift (F1-SH), tombol tutup hari manual (pasca-pilot), setelan per perangkat, penegakan hanya-baca
tenant `suspended`.
