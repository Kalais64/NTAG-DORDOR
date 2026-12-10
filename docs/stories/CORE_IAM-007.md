# CORE_IAM-007 — Staf: tambah/ubah/nonaktifkan, 5 peran bawaan, penugasan outlet, atur/reset PIN
**Modul:** CORE_IAM · **BP:** BP-01.S5; BR-01-2 (aktivasi outlet, G1-8), BR-01-5, BR-01-6, BR-01-9 · **Backlog:** G1-6 (+ AC G1-8)
· **Estimasi:** ≤1 hari agen · **Status:** Draft (re-review)
**Dependensi:** CORE_IAM-010 (`@PermissionScope({scope:'any_outlet'})`, facade `CoreIam.permittedOutlets`), CORE_IAM-005 (sesi backoffice), CORE_IAM-003 (merge paling lambat bersama story ini), CORE_IAM-002 (kolom PIN, registry izin),
PLATFORM-011 (audit) · **Dibutuhkan oleh:** G1-3 (aktivasi outlet memakai evaluator yang sama), onboarding pilot
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `ERD.md` §3–5, `CORE_IAM-002.md`, `CORE_IAM-003.md`.

**User story:** Sebagai Owner (atau Manager untuk outletnya), saya menambah staf, memberi peran bawaan dan outlet, mengatur PIN 6 digit,
mereset PIN yang terblokir, dan menonaktifkan staf yang keluar, tanpa bisa memberi hak lebih tinggi dari hak saya sendiri.

## Aturan
- **Izin** `iam.staff.manage` (bawaan Owner & Manager, didaftarkan core-iam di registry izin CORE_IAM-002, diterapkan `syncSystemRoles`).
  Semua route `/iam/staff*` ber-`@PermissionScope({scope:'any_outlet'})` (CORE_IAM-010): guard meloloskan bila izin dipegang di ≥1 outlet; use
  case **wajib** mempersempit lewat `CoreIam.permittedOutlets(tx, userId, 'iam.staff.manage')` → `P` (semua outlet tenant bila penugasan "semua
  outlet"). Daftar hanya memuat staf yang penugasannya beririsan dengan `P` ("semua outlet" beririsan dengan setiap outlet); tulis mensyaratkan
  penugasan lama **dan** baru ⊆ `P` (aturan di bawah). Peran = 5 peran bawaan BR-01-6 (`is_system`); editor peran ditunda (U2).
- **Anti-eskalasi (aturan sistem):** pangkat Owner 3, Manager 2, Kasir/Barista/Pelayan 1. Aktor hanya boleh membuat/mengubah/mereset PIN/
  menonaktifkan staf yang pangkat lama **dan** barunya < pangkat aktor; Owner boleh mengelola Owner lain. Manager hanya untuk staf yang **seluruh** penugasan lama
  dan barunya berada di outlet tempat ia memegang `iam.staff.manage` (staf SNP+KMG tidak bisa diubah Manager yang hanya memegang SNP);
  penugasan "semua outlet" hanya oleh Owner. Diri sendiri: hanya nama tampilan dan PIN sendiri; peran/outlet/status
  sendiri → 403 `SELF_CHANGE_FORBIDDEN`.
- **BR-01-5:** menurunkan atau menonaktifkan Owner aktif terakhir → 409 `LAST_OWNER`; diserialkan dengan `pg_advisory_xact_lock('iam.owner-guard:'
  + tenant)` agar dua permintaan paralel tidak menghapus semua Owner.
- **Penugasan (Fase 1):** satu peran per staf untuk semua outletnya; `outlets` = `'all'` (satu baris `outlet_id` kosong) atau 1–20 outlet tenant
  (diganti utuh, audit before/after). Outlet tenant lain/tidak ada → 422 `OUTLET_NOT_FOUND`. Nama tampilan 1–40, unik per tenant di antara staf
  aktif tanpa beda huruf besar/kecil (daftar nama di POS) → 409 `NAME_TAKEN`, ditegakkan DB: migrasi indeks unik parsial
  (`tenant_id`, `lower(display_name)`) `WHERE status = 'active'` (ERD `iam.user`); pelanggaran unik dipetakan ke 409, jadi dua tambah paralel
  bernama sama → satu 201, satu 409; mengaktifkan lagi staf yang namanya sudah dipakai staf aktif → 409. Fixture test yang bentrok diganti namanya.
- **PIN:** 6 digit (aturan sistem), argon2id, tidak pernah dikembalikan/diaudit. Ditolak 422 `PIN_WEAK` bila digit sama semua atau urutan naik/
  turun (`123456`, `654321`). Atur/reset PIN mengosongkan `pin_failed_count`, `pin_locked_until`, `pin_consecutive_failures`, `pin_blocked_at`,
  `pin_reset_required`, dan mencabut semua `auth_session` `pos_pin` staf itu (transaksi sama). Owner hasil provisioning mengatur PIN dirinya di sini.
- **Nonaktifkan** → `status = disabled` + semua `auth_session` staf itu `revoked` (CORE_IAM-003); aktifkan lagi tidak memulihkan sesi.
- **Cabut banyak family** (reset PIN, nonaktifkan): kunci semua family sesi staf itu terurut `family_id` (advisory lock per (`tenant_id`, `family_id`), ERD `iam.auth_session`, `0020`) sebelum mencabut. AC: reset PIN/nonaktifkan bersamaan dengan refresh sesi staf itu → tanpa deadlock; refresh yang kalah → 401, tidak ada sesi hidup tersisa.
- **Aktivasi outlet (G1-8, BR-01-2):** setiap tulis yang menyentuh penugasan/PIN/peran memanggil evaluator `activateOutletIfReady(tx, outletId)`
  (juga dipakai `CoreIam.recordPosDevicePaired`, G1-3): outlet `setup` + `first_pos_paired_at` terisi + ≥1 staf `active` ber-PIN (bukan
  `pin_reset_required`) yang ditugaskan ke outlet itu/semua outlet dengan izin `pos.payment.cash` → `active` + audit `outlet.activate`. Tidak turun otomatis.
- **Audit** (transaksi sama): `iam.staff.create`, `iam.staff.update` (nama, peran, outlet, status; before/after), `iam.pin.reset`. Tanpa outbox.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** Rina (Owner A) login backoffice **When** `POST /iam/staff {displayName: 'Tono', roleCode: 'kasir', outlets: [SNP], pin: '482915'}` **Then** 201; Tono muncul di `GET /pos/staff` A·SNP·K1 dan bisa login PIN; audit `iam.staff.create` tanpa PIN/hash. PIN `111111`/`123456`/`654321` → 422 `PIN_WEAK`; nama `sari` → 409 `NAME_TAKEN` | `staff.create` |
| AC2 | **Given** Mila (Manager SNP, fixture) **Then** buat kasir SNP → 201; buat manager → 403; outlet KMG atau `'all'` → 403; ubah Rina → 403; kasir Budi (fixture test, ditugaskan SNP + KMG): `PATCH` nama/status, `PUT` PIN, atau `outlets: [SNP]` → 403 `FORBIDDEN` dan Budi tidak berubah (Owner Rina → 200); ubah peran/status sendiri → 403 `SELF_CHANGE_FORBIDDEN`. **Given** Owner Rina dan Owner kedua Yudi **When** Rina menonaktifkan Yudi dan Yudi menurunkan Rina secara paralel **Then** tepat satu sukses, yang lain 409 `LAST_OWNER`; tenant selalu punya ≥1 Owner aktif | `staff.escalation`, `staff.last-owner` |
| AC3 | **Given** Sari `blocked` + `pin_reset_required` dan punya sesi PIN di K1 **When** Rina `PUT /iam/staff/{Sari}/pin` **Then** 5 kolom PIN dikosongkan, sesi `pos_pin` Sari `revoked`, audit `iam.pin.reset`; Sari login dengan PIN baru → 200. **When** Sari dinonaktifkan **Then** request berikutnya dengan token lamanya → 401 (CORE_IAM-003), semua sesinya `revoked`, Sari hilang dari `GET /pos/staff`. **Balapan:** reset PIN dan nonaktifkan masing-masing bersamaan dengan refresh sesi Sari (2 family, diulang ≥20×) → tanpa deadlock/timeout; refresh yang kalah → 401; tidak ada sesi Sari yang masih `active` | `staff.pin-reset`, `staff.disable`, `staff.revoke-race` |
| AC4 | **Given** outlet `KOPC·SNP` `setup` dengan `first_pos_paired_at` terisi **When** Owner menambah kasir ber-PIN **Then** outlet `active` + audit `outlet.activate`; kasir tanpa PIN atau barista ber-PIN → tetap `setup`. **Isolasi tenant:** Rina `PATCH` Dewi (B) → 404; `GET /iam/staff` A tanpa staf B; `outlets` berisi outlet B → 422 `OUTLET_NOT_FOUND` | `staff.outlet-activation`, `staff.tenant-isolation` |
| AC5 | **Given** `/backoffice/staff` di Chrome Android (tablet + HP) dan Safari iPad **Then** daftar staf (nama, peran, outlet, lencana PIN normal/terkunci/diblokir/wajib reset), form tambah/ubah dengan pilihan peran yang dibatasi pangkat aktor, isian PIN 6 digit tersamar + konfirmasi, dialog konfirmasi nonaktifkan; target ketuk ≥44 px. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-staff.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/staff.ts`) · Bearer backoffice · izin `iam.staff.manage`
| Endpoint | Request (Zod strict) | Respons |
|---|---|---|
| `GET /iam/staff` | — | `{ staff: [{ id, displayName, roleCode, outlets: 'all' \| uuid[], status, hasPin, pinStatus: 'normal'\|'locked'\|'blocked'\|'reset_required', hasAccount }] }` (hanya yang boleh dilihat aktor) |
| `POST /iam/staff` | `{ displayName: 1–40, roleCode: SystemRoleCode, outlets: 'all' \| uuid[1–20], pin?: /^\d{6}$/ }` | 201 staf · 403 · 409 `NAME_TAKEN` · 422 `PIN_WEAK` / `OUTLET_NOT_FOUND` |
| `PATCH /iam/staff/{id}` | `{ displayName?, roleCode?, outlets?, status?: 'active'\|'disabled' }` (≥1 field) | 200 · 403 `FORBIDDEN`/`SELF_CHANGE_FORBIDDEN` · 404 · 409 `LAST_OWNER`/`NAME_TAKEN` |
| `PUT /iam/staff/{id}/pin` | `{ pin: /^\d{6}$/ }` | 204 · 403 · 404 · 422 `PIN_WEAK` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.user (`display_name`, `pin_hash`, 5 kolom PIN, `status`) | tulis | tenant |
| iam.user_outlet_role (diganti utuh), role, role_permission (sync `iam.staff.manage`) | tulis / baca | outlet / tenant |
| iam.auth_session | tulis (`revoked`) | tenant |
| iam.outlet (`setup → active`) | tulis lewat evaluator | tenant |
| platform.audit_log | tulis | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±370 baris non-test) | Kontrak (±60), use case daftar/buat/ubah/PIN + aturan pangkat + penyempitan `permittedOutlets` + `LAST_OWNER` lock (±200), migrasi indeks unik parsial nama (±10), evaluator aktivasi outlet (±30), izin di registry core-iam + matriks test registry (±10), controller + audit (±60), test AC1–4 | `apps/api/drizzle/`, `packages/contracts/src/iam/` (termasuk `permission.ts`), `apps/api/src/modules/core-iam/`, `apps/api/src/permission-registry.test.ts` (diserialkan: satu PR penambah izin per waktu) |
| FE · PR 2 (±300 baris non-test) | `/backoffice/staff`: daftar, form, dialog PIN & nonaktifkan, MSW, smoke AC5 | `apps/staff/src/routes/backoffice/`, `apps/staff/src/features/staff/`, `apps/staff/src/mocks/` |
| QA | Eskalasi hak (IDOR `userId`, outlet tenant lain, Manager → Owner), PIN di log/audit, balapan `LAST_OWNER` | `tests/security/` |

**Di luar scope:** undang/buat akun backoffice untuk staf (email), editor peran & izin per kafe (CLI G1-11), PIN diubah staf sendiri di POS,
hapus staf (hanya nonaktif), riwayat audit di UI.
