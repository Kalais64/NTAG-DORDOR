# CORE_IAM-009 — Profil outlet & teks struk, jam tutup hari berlaku hari usaha berikutnya
**Modul:** CORE_IAM · **BP:** BP-01.S3, BP-09.S1/S2; BR-01-8, BR-09-1, BR-09-2 · **Backlog:** G1-5c (dari G1-5b, dipecah 8 Des)
· **Estimasi:** ≤0,5 hari agen · **Status:** Draft (review)
**Dependensi:** CORE_POS-005 (kerangka halaman setelan), CORE_IAM-005, CORE_IAM-002 (registry izin), PLATFORM-011 · **Dibutuhkan oleh:**
onboarding pilot (nama, NPWPD, teks struk), G1-10 (header/footer struk), job tutup hari BR-09-2
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `BP-09`, `ERD.md` §4–5, `CORE_POS-005.md`.

**User story:** Sebagai Owner, saya mengatur nama outlet, NPWPD, teks kepala/kaki struk, dan jam tutup hari usaha, tanpa menggeser
hari usaha yang sedang berjalan.

## Aturan
- Bagian "Profil & struk" di halaman `/backoffice/outlets/:id/settings` (kerangka CORE_POS-005). Bearer backoffice; `PATCH` butuh izin baru
  `iam.outlet.manage` (bawaan Owner, registry core-iam) per outlet lewat `CoreIam.hasPermission`; `GET` untuk staf yang ditugaskan (hanya-baca).
- `name` 1–80, `npwpd` ≤30 atau `null`, `receiptHeader`/`receiptFooter` ≤300 karakter dan ≤6 baris (aturan sistem: muat di struk 58 mm).
  `timezone` hanya bisa diubah selama outlet `setup` → selain itu 409 `OUTLET_NOT_IN_SETUP` (nomor nota & tanggal usaha bergantung padanya).
- `dayCutoff` 00:00–12:00 (Katalog setelan ERD §5, `iam.outlet.day_cutoff`) **berlaku hari usaha berikutnya**: disimpan sebagai
  `day_cutoff_next` + `day_cutoff_next_from` (= tanggal usaha besok menurut zona outlet); `CoreIam.outletClock(tx, outletId, businessDate?)`
  memakai nilai baru mulai tanggal itu, dan memindahkannya ke `day_cutoff` secara malas saat tanggal itu tercapai (tulis pertama di tanggal itu).
  Perubahan kedua sebelum berlaku menimpa nilai tertunda. Hari usaha yang sedang berjalan dan `business_day` yang sudah dibuka tidak bergeser.
- Satu transaksi: update + audit `iam.outlet.update` (before/after). Isi sama → 200 tanpa audit. Tanpa event outbox: POS mengambil profil lewat
  ETag snapshot (ADR-003 #2); struk yang sudah dicetak tidak berubah.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** A·SNP `active`, `day_cutoff` 05:00, Rina (Owner) **When** `PATCH` profil `dayCutoff: '03:00'` dengan `now` = 2026-12-07 10:00 WIB (diberikan ke use case sebagai argumen `now`, tanpa jam palsu), header/footer baru **Then** 200 + 1 audit; `outletClock(SNP, 2026-12-07)` = 05:00, `outletClock(SNP, 2026-12-08)` = 03:00; PATCH kedua `dayCutoff: '04:00'` sebelum 8 Des → yang berlaku 8 Des 04:00 | `outlet-profile.day-cutoff` |
| AC2 | **When** `timezone` diubah pada outlet `active` → 409 `OUTLET_NOT_IN_SETUP` (outlet `setup` → 200); footer 7 baris atau 301 karakter → 400; `dayCutoff: '13:00'` → 400; `npwpd: null` → 200; PATCH isi sama → 200 tanpa audit | `outlet-profile.validation` |
| AC3 | **Izin & isolasi tenant.** **Given** Mila (Manager SNP) **Then** GET SNP 200 hanya-baca, PATCH → 403, GET KMG → 403; token PIN → 401; Rina (A) PATCH outlet B·SNP → 404, B tidak berubah; audit ber-`tenant_id` A | `outlet-profile.authz`, `outlet-profile.tenant-isolation` |
| AC4 | **Given** bagian "Profil & struk" di Chrome Android (tablet + HP) dan Safari iPad **Then** pratinjau teks struk 32/48 kolom berubah saat mengetik, keterangan "Jam tutup hari baru berlaku besok (tanggal)", zona waktu terkunci bila outlet sudah aktif, Manager hanya-baca. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-outlet-profile.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/outlet.ts`) · Bearer backoffice
| Endpoint | Request (Zod strict) | Respons |
|---|---|---|
| `GET /outlets/{outletId}/profile` | — | `{ profile: {name, npwpd, receiptHeader, receiptFooter, timezone, dayCutoff, status}, dayCutoffNext?: {value, from: date}, canEdit }` |
| `PATCH /outlets/{outletId}/profile` · izin `iam.outlet.manage` | `{ name?, npwpd?: string\|null, receiptHeader?, receiptFooter?, timezone?, dayCutoff?: 'HH:MM' }` (≥1 field) | 200 seperti GET · 400 · 403 · 404 · 409 `OUTLET_NOT_IN_SETUP` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.outlet (`name`, `npwpd`, `receipt_header`, `receipt_footer`, `timezone`, `day_cutoff`, + `day_cutoff_next`, `day_cutoff_next_from`) | tulis | tenant (akar outlet) |
| iam.role_default_grant, role_permission (registry: `iam.outlet.manage`) | tulis lewat `syncSystemRoles` | tenant |
| platform.audit_log | tulis | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±150 baris non-test) | Migrasi 2 kolom (±10), `outletClock(businessDate)` + pemindahan malas (±40), use case get/patch + audit (±60), izin di registry core-iam (±5), kontrak (±20), test AC1–3 | `apps/api/drizzle/`, `apps/api/src/modules/core-iam/`, `packages/contracts/src/iam/` |
| FE · PR 2 (±150 baris non-test) | Bagian "Profil & struk" + pratinjau struk, MSW, smoke AC4 | `apps/staff/src/features/outlet-settings/`, `apps/staff/src/mocks/` |
| QA | Manipulasi `outletId`, ganti zona waktu outlet aktif lewat API langsung | `tests/security/` |

**Di luar scope:** logo struk, alamat/telepon terstruktur (cukup di header), penegakan hanya-baca tenant `suspended`, buat/tutup outlet (CORE_IAM-004).
