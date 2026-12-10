# CORE_IAM-009 — Profil outlet & teks struk, jam tutup hari berlaku hari usaha berikutnya
**Modul:** CORE_IAM · **BP:** BP-01.S3, BP-09.S1/S2; BR-01-8, BR-09-1, BR-09-2 · **Backlog:** G1-5c (dari G1-5b, dipecah 8 Des)
· **Estimasi:** ≤0,5 hari agen · **Status:** Ready
**Dependensi:** CORE_IAM-010 (`@PermissionScope({scope:'outlet'})`, izin baca `iam.outlet.settings.view`), CORE_POS-005 (kerangka halaman
setelan), CORE_IAM-005, CORE_IAM-002 (registry izin), PLATFORM-011 · **Dibutuhkan oleh:**
onboarding pilot (nama, NPWPD, teks struk), G1-10 (header/footer struk), job tutup hari BR-09-2
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `BP-09`, `ERD.md` §4–5, `CORE_POS-005.md`.

**User story:** Sebagai Owner, saya mengatur nama outlet, NPWPD, teks kepala/kaki struk, dan jam tutup hari usaha, tanpa menggeser
hari usaha yang sedang berjalan.

## Aturan
- Bagian "Profil & struk" (berkas `features/outlet-settings/sections/`, kerangka CORE_POS-005). Bearer backoffice, kedua route
  `{scope:'outlet', outletParam:'outletId'}` (CORE_IAM-010); `PATCH` butuh izin baru `iam.outlet.manage` (bawaan Owner, registry core-iam);
  `GET` butuh `iam.outlet.settings.view` (bawaan Owner & Manager, CORE_IAM-010), `canEdit` = memegang `iam.outlet.manage` di outlet itu.
- `name` 1–80, `npwpd` ≤30 atau `null`, `receiptHeader`/`receiptFooter` ≤300 karakter dan ≤6 baris (aturan sistem: muat di struk 58 mm).
  `timezone` hanya bisa diubah selama outlet `setup` → selain itu 409 `OUTLET_NOT_IN_SETUP` (nomor nota & tanggal usaha bergantung padanya).
- `dayCutoff` 00:00–12:00 (Katalog setelan ERD §5, `iam.outlet.day_cutoff`) **berlaku hari usaha berikutnya** (BR-09-1): PATCH menyimpan
  `day_cutoff_next` + `day_cutoff_next_from` = `businessDate(now)` + 1. Perubahan kedua sebelum berlaku menimpa nilai tertunda (tanggal sama).
- **Facade** `CoreIam.outletClock(tx, outletId, at: Date) → { timezone, businessDate, cutoff }`, **murni dari 3 kolom** (`day_cutoff`,
  `day_cutoff_next`, `day_cutoff_next_from`; tidak menulis apa pun): `cutoff(d)` = `day_cutoff_next` bila `d ≥ day_cutoff_next_from`, selain itu
  `day_cutoff`; `start(d)` = tanggal `d` pukul `cutoff(d)` waktu lokal outlet; `businessDate` = satu-satunya `d` dengan `start(d) ≤ at <
  start(d+1)`; `cutoff` = `cutoff(businessDate)`. **Malam peralihan:** hari usaha `from − 1` berakhir di `start(from)` dengan jam baru, jadi lebih
  pendek (jam dimajukan) atau lebih panjang (dimundurkan) dari 24 jam; karena rentang 00:00–12:00, `start(d+1) − start(d)` selalu 12–36 jam,
  sehingga tiap instan tepat punya satu tanggal usaha, tanpa tanggal terlewat atau ganda. Hitungan ada di fungsi murni domain core-iam (unit test,
  tanpa DB). Pemanggil lama `core-shift/application/open-shift.ts` memakai `businessDate` dari facade (tidak menghitung sendiri); test lama
  `outletClock` (`pin-login.int.test.ts`, `create-outlet.int.test.ts`, `open-shift.test.ts`) dipindah ke bentuk baru dengan assertion zona +
  jam tetap ada, ditambah `businessDate`.
- **Konsolidasi (tanpa pemindahan malas):** PATCH apa pun memindahkan `day_cutoff_next` ke `day_cutoff` dan mengosongkan pasangan itu bila
  `day_cutoff_next_from ≤ businessDate(now) − 3` (lewat jendela offline maks 72 jam, `auth.offline_pin_window_hours`; angka 3 hari diturunkan di
  kode dari konstanta batas atas rentang setelan itu di `packages/contracts` — `ceil(maks jam / 24)` — bukan literal; jadi instan yang masih bisa
  disinkron tetap dihitung tepat); tidak mengubah hasil `outletClock` untuk instan sesudahnya, tanpa audit tersendiri. PATCH `dayCutoff` saat
  peralihan terakhir sudah berlaku tetapi belum lewat 3 hari → 409 `DAY_CUTOFF_RECENTLY_CHANGED {availableFrom}`. Hari usaha yang sedang
  berjalan dan `business_day` yang sudah dibuka tidak bergeser; tanggal usaha yang sudah tersimpan tidak dihitung ulang.
- Satu transaksi: update + audit `iam.outlet.update` (before/after). Isi sama → 200 tanpa audit. Tanpa event outbox: POS mengambil profil lewat
  ETag snapshot (ADR-003 #2); struk yang sudah dicetak tidak berubah.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** A·SNP `active`, `day_cutoff` 05:00, Rina (Owner) **When** `PATCH` profil `dayCutoff: '03:00'` dengan `now` = 2026-12-07 10:00 WIB (argumen `now` use case, tanpa jam palsu), header/footer baru **Then** 200 + 1 audit, `day_cutoff_next` 03:00 dari 8 Des, `day_cutoff` tetap 05:00; `outletClock(SNP, 7 Des 12:00)` = {7 Des, 05:00}; PATCH kedua `dayCutoff: '04:00'` sebelum 8 Des → tertunda 04:00 dari 8 Des. **Konsolidasi:** PATCH `name` pada 11 Des → `day_cutoff` = nilai tertunda, pasangan kosong, `outletClock` 11 Des tidak berubah; PATCH `dayCutoff` pada 9 Des (peralihan 8 Des) → 409 `DAY_CUTOFF_RECENTLY_CHANGED {availableFrom: 11 Des}`; `outletClock` tidak pernah menulis | `outlet-profile.day-cutoff` |
| AC1b | **Malam peralihan (fungsi murni, WIB).** **Dimajukan 05→03 dari 8 Des:** 8 Des 02:59 → {7 Des, 05:00}; 8 Des 03:00 dan **04:00** → {8 Des, 03:00} (hari usaha 7 Des = 22 jam). **Dimundurkan 03→05 dari 8 Des:** 8 Des **04:00** dan 04:59 → {7 Des, 03:00} (hari usaha 7 Des = 26 jam); 8 Des 05:00 → {8 Des, 05:00}. Tanpa nilai tertunda → sama dengan perilaku CORE_SHIFT-001 (`businessDateFor`); outlet WITA (Asia/Makassar) memakai jam lokalnya; untuk setiap instan berurutan per menit 6–10 Des, tanggal usaha tidak pernah mundur dan tidak melompat >1 hari | `outlet-clock.transition` |
| AC2 | **When** `timezone` diubah pada outlet `active` → 409 `OUTLET_NOT_IN_SETUP` (outlet `setup` → 200); footer 7 baris atau 301 karakter → 400; `dayCutoff: '13:00'` → 400; `npwpd: null` → 200; PATCH isi sama → 200 tanpa audit | `outlet-profile.validation` |
| AC3 | **Izin & isolasi tenant.** **Given** Mila (Manager SNP) **Then** GET SNP 200 `canEdit` false, PATCH → 403, GET KMG → 403; `iam.outlet.settings.view` Mila dicabut operator → GET SNP 403; token PIN → 401; Rina (A) PATCH outlet B·SNP → 404, B tidak berubah; audit ber-`tenant_id` A | `outlet-profile.authz`, `outlet-profile.tenant-isolation` |
| AC4 | **Given** bagian "Profil & struk" di Chrome Android (tablet + HP) dan Safari iPad **Then** pratinjau teks struk 32/48 kolom berubah saat mengetik, keterangan "Jam tutup hari baru berlaku besok (tanggal)", zona waktu terkunci bila outlet sudah aktif, Manager hanya-baca. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-outlet-profile.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/outlet.ts`) · Bearer backoffice
| Endpoint | Request (Zod strict) | Respons |
|---|---|---|
| `GET /outlets/{outletId}/profile` · izin `iam.outlet.settings.view` | — | `{ profile: {name, npwpd, receiptHeader, receiptFooter, timezone, dayCutoff (= cutoff tanggal usaha sekarang), status}, dayCutoffNext?: {value, from: date} (hanya bila belum berlaku), canEdit }` |
| `PATCH /outlets/{outletId}/profile` · izin `iam.outlet.manage` | `{ name?, npwpd?: string\|null, receiptHeader?, receiptFooter?, timezone?, dayCutoff?: 'HH:MM' }` (≥1 field) | 200 seperti GET · 400 · 403 · 404 · 409 `OUTLET_NOT_IN_SETUP` / `DAY_CUTOFF_RECENTLY_CHANGED {availableFrom: date}` |
| Facade `CoreIam` | `outletClock(tx, outletId, at: Date) → { timezone, businessDate: 'YYYY-MM-DD', cutoff: 'HH:MM' }` (menggantikan `outletClock(tx, outletId) → {timezone, dayCutoff}`) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.outlet (`name`, `npwpd`, `receipt_header`, `receipt_footer`, `timezone`, `day_cutoff`, + `day_cutoff_next`, `day_cutoff_next_from`) | tulis | tenant (akar outlet) |
| iam.role_default_grant, role_permission (registry: `iam.outlet.manage`; `iam.outlet.settings.view` milik CORE_IAM-010) | tulis lewat `syncSystemRoles` | tenant |
| platform.audit_log | tulis | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±170 baris non-test) | Migrasi 2 kolom (±10), fungsi murni tanggal usaha + `outletClock(at)` (±40), pemanggil `open-shift.ts` (±5), use case get/patch + konsolidasi + audit (±70), izin di registry core-iam + matriks test registry (±5), kontrak (±20), test AC1–3 (+ test lama `outletClock` dipindah ke bentuk baru) | `apps/api/drizzle/`, `apps/api/src/modules/core-iam/`, `apps/api/src/modules/core-shift/application/open-shift*.ts`, `apps/api/test/` (test `outletClock` lama), `packages/contracts/src/iam/` (termasuk `permission.ts`), `apps/api/src/permission-registry.test.ts` (diserialkan: satu PR penambah izin per waktu) |
| FE · PR 2 (±150 baris non-test) | Berkas bagian "Profil & struk" + pratinjau struk (didaftarkan otomatis ke kerangka CORE_POS-005, tanpa menyentuh route), MSW, smoke AC4 | `apps/staff/src/features/outlet-settings/sections/`, `apps/staff/src/mocks/` |
| QA | Manipulasi `outletId`, ganti zona waktu outlet aktif lewat API langsung | `tests/security/` |

**Di luar scope:** logo struk, alamat/telepon terstruktur (cukup di header), penegakan hanya-baca tenant `suspended`, buat/tutup outlet (CORE_IAM-004).
