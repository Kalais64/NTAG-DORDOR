# CORE_POS-006 — Halaman setelan outlet: profil & struk, shift, metode bayar, cetak otomatis
**Modul:** CORE_POS (metode bayar) + CORE_IAM (profil & struk) + CORE_SHIFT (setelan shift) + CORE_DEVICE (`auto_print`); tiap bagian ditulis
modul pemiliknya, tanpa tulisan lintas modul · **BP:** BP-01.S3, BP-01.S7; BR-01-8, BR-03-3/5/6/7, BR-04-7/15, BR-09-1/2 · **Backlog:** G1-5b (B7)
· **Estimasi:** ≤1 hari agen · **Status:** Draft (review)
**Dependensi:** CORE_POS-005 (kerangka halaman), CORE_POS-004 (baris bawaan), CORE_IAM-005, PLATFORM-011; bagian cetak otomatis butuh G1-10
(`print_route`) · **Dibutuhkan oleh:** onboarding pilot (Owner meninjau setelan bawaan sekali)
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `ERD.md` §4–5, `CORE_POS-005.md`, `CORE_POS-004.md`.

**User story:** Sebagai Owner, di satu halaman setelan outlet saya meninjau profil & teks struk, aturan shift dan kas, metode bayar yang
dipakai, serta struk otomatis atau tidak, tanpa meminta operator.

## Aturan
- **Satu halaman, empat bagian, empat endpoint milik modulnya** (Bearer backoffice, izin per outlet lewat `CoreIam.hasPermission`; izin baru
  `sinceVersion` = versi tertinggi di `main` saat merge + 1). GET boleh untuk staf yang ditugaskan ke outlet itu (hanya-baca tanpa izin tulis).
  Setiap tulis: satu transaksi + audit before/after (BR-01-8); isi sama → 200 tanpa audit. Tanpa event outbox: POS mengambil perubahan saat
  login dan lewat ETag snapshot tiap 5 mnt (ADR-003 #2); setelan pajak tetap lewat `TaxSettingsChanged` (CORE_POS-005).
- **Profil & struk** (core-iam, izin `iam.outlet.manage`, Owner; audit `iam.outlet.update`): `name` 1–80, `npwpd` ≤30, `receiptHeader`/`receiptFooter`
  ≤300 karakter dan ≤6 baris. `timezone` hanya bisa diubah selama outlet `setup` (selain itu 409 `OUTLET_NOT_IN_SETUP`). `dayCutoff` 00:00–12:00
  **berlaku hari usaha berikutnya** (ERD §5): disimpan sebagai `day_cutoff_next` + `day_cutoff_next_from` (= tanggal usaha besok, zona outlet);
  `CoreIam.outletClock(tx, outletId, businessDate?)` memakai nilai baru mulai tanggal itu, jadi hari usaha yang sedang berjalan tidak bergeser.
- **Shift** (core-shift, izin `shift.settings.manage`, Owner; audit `shift.settings.update`): kas awal default, toleransi selisih, batas kas keluar
  tanpa persetujuan (Rupiah ≥0, ≤ Rp100.000.000), hitung buta (bool), jeda tutup hari otomatis 0–360 mnt. Berlaku untuk shift yang dibuka berikutnya.
- **Metode bayar** (core-pos, izin `pos.settings.manage`; audit `pos.payment_method.update`): per metode `isActive`, `requiresReference`
  (qris_static/edc), `label` 1–30. `cash` tidak bisa dinonaktifkan → 422 `CASH_ALWAYS_ACTIVE` (jalur offline); `qris_dynamic` tidak tampil sampai
  ada integrasi Midtrans.
- **Cetak otomatis** (core-device, izin `device.print.manage`, Owner & Manager; audit `device.print_route.update`): `autoPrint` per rute
  ber-operator (`receipt`, `order_copy`, `shift_report`); rute `station:<id>` → 422 `STATION_ALWAYS_AUTO` (BR-04-15). Bagian ini tampil hanya bila
  outlet punya `print_route` (G1-10); bila G1-10 belum merge saat story ini dikerjakan, endpoint & bagiannya dipindah ke story G1-10.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** A·SNP `active`, `day_cutoff` 05:00, Rina (Owner) **When** pada 2026-12-07 10:00 WIB `PATCH` profil `dayCutoff: '03:00'`, header/footer baru **Then** 200, audit; `outletClock(SNP, 2026-12-07)` tetap 05:00, `outletClock(SNP, 2026-12-08)` = 03:00; `timezone` diubah → 409 `OUTLET_NOT_IN_SETUP` (outlet `setup` → 200); footer 7 baris → 400 | `outlet-profile.update` (jam palsu) |
| AC2 | **Given** setelan shift bawaan **When** `PUT` kas awal Rp200.000, toleransi Rp5.000, hitung buta false **Then** 200 + audit; shift SNP berikutnya memakai kas awal default Rp200.000; toleransi −1 atau jeda 400 mnt → 400 | `shift-settings.update` |
| AC3 | **Given** metode bawaan G1-4 **When** QRIS dinonaktifkan dan EDC `requiresReference` false **Then** 200 + 2 audit, daftar metode untuk POS tanpa QRIS; menonaktifkan `cash` → 422 `CASH_ALWAYS_ACTIVE`. **Given** rute `receipt` & `station:<bar>` **When** `autoPrint` `receipt` false → 200 + audit; `station:<bar>` → 422 `STATION_ALWAYS_AUTO` | `payment-methods.update`, `print-routes.auto-print` |
| AC4 | **Izin & isolasi tenant.** **Given** Mila (Manager SNP) **Then** ubah shift/profil/metode bayar → 403, ubah `autoPrint` SNP → 200, semua GET SNP → 200 hanya-baca, outlet KMG → 403. Rina (A) memakai `outletId`/`methodId`/`routeKey` milik B·SNP di keempat endpoint → 404, data B tidak berubah; token PIN → 401 | `outlet-settings.authz`, `outlet-settings.tenant-isolation` |
| AC5 | **Given** `/backoffice/outlets/:id/settings` di Chrome Android (tablet + HP) dan Safari iPad **Then** empat bagian (plus bagian pajak CORE_POS-005) dengan tombol Simpan per bagian, input Rupiah berformat ribuan, sakelar metode bayar (Tunai terkunci aktif), pratinjau teks struk 32/48 kolom, keterangan "Jam tutup hari baru berlaku besok"; bagian tanpa izin tampil hanya-baca. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-outlet-settings.spec.ts` |

## Sketsa kontrak · Bearer backoffice
| Endpoint (pemilik) | Request (Zod strict) | Respons |
|---|---|---|
| `GET`/`PATCH /outlets/{id}/profile` (core-iam, `iam/outlet.ts`) | `{ name?, npwpd?: string\|null, receiptHeader?, receiptFooter?, timezone?, dayCutoff?: 'HH:MM' }` | `{ profile, dayCutoffNext?: {value, from: date}, canEdit }` · 409 `OUTLET_NOT_IN_SETUP` |
| `GET`/`PUT /outlets/{id}/shift-settings` (core-shift, `shift/settings.ts`) | `{ defaultOpeningFloat, cashVarianceTolerance, cashOutApprovalLimit: Rupiah, blindClose: bool, dayAutoCloseDelayMinutes: 0–360 }` | `{ settings, canEdit }` |
| `GET /outlets/{id}/payment-methods` · `PATCH …/{methodId}` (core-pos) | `{ isActive?, requiresReference?, label? }` | `{ methods: [{ id, code, kind, label, isActive, requiresReference }], canEdit }` · 422 `CASH_ALWAYS_ACTIVE` |
| `GET /outlets/{id}/print-routes` · `PATCH …/{routeKey}` (core-device) | `{ autoPrint: bool }` | `{ routes: [{ routeKey, printerName, autoPrint, editable }] }` · 422 `STATION_ALWAYS_AUTO` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.outlet (`name`, `npwpd`, `receipt_*`, `timezone`, + `day_cutoff_next`, `day_cutoff_next_from`) | tulis | tenant (akar outlet) |
| shift.outlet_shift_settings · pos.outlet_payment_method · device.print_route (`auto_print`) | tulis | outlet |
| iam.role_permission (sync 3 izin baru), platform.audit_log | tulis | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±180 baris non-test) | core-iam profil + `day_cutoff_next` + `outletClock(businessDate)` (±90), core-shift setelan (±60), izin bawaan (±10), kontrak (±20), test AC1–2 + bagian AC4 | `apps/api/drizzle/`, `apps/api/src/modules/core-iam/`, `apps/api/src/modules/core-shift/`, `packages/contracts/src/{iam,shift}/` |
| BE · PR 2 (±140 baris non-test) | core-pos metode bayar (±70), core-device `auto_print` (±50), kontrak (±20), test AC3 + sisa AC4 | `apps/api/src/modules/core-pos/`, `apps/api/src/modules/core-device/`, `packages/contracts/src/{pos,device}/` |
| FE · PR 3 (±300 baris non-test) | Empat bagian di halaman CORE_POS-005, input Rupiah, pratinjau struk, MSW, smoke AC5 | `apps/staff/src/features/outlet-settings/`, `apps/staff/src/mocks/` |

**Di luar scope:** setelan perangkat (`outlet_device_settings`, halaman perangkat G1-3), kunci Midtrans BYO (pasca-pilot), tambah metode bayar baru,
setelan modul opsional (`outlet_module.config`), logo struk, penegakan hanya-baca tenant `suspended`.
