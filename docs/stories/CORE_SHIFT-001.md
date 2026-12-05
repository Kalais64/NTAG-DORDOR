# CORE_SHIFT-001 — Buka shift online + upsert hari usaha oleh server
**Modul:** CORE_SHIFT · **BP:** BP-03.S2, BR-03-1, BR-03-3, BR-03-11, BR-09-1 · **Estimasi:** ≤1 hari agen · **Status:** Approved
**Dependensi:** PLATFORM-002, CORE_IAM-001 (`CoreIam.outletClock`), CORE_CATALOG-001 (`RupiahCodec` untuk `openingFloat`) · **Dibutuhkan oleh:** CORE_POS-002, CORE_POS-003
**Konteks (≤5):** `CLAUDE.md`, `BP-03`, `BP-09` (BR-09-1), `ERD.md` §4–5, `E1-seed.md`.

**User story:** Sebagai kasir, setelah login PIN saya membuka shift dengan kas awal yang sudah terisi dari setelan outlet (boleh saya
ubah), agar laci perangkat ini siap menerima pembayaran dan semua transaksinya masuk ke hari usaha yang benar.

## Aturan
- Satu shift `open` per perangkat. ID shift = UUIDv7 dari klien (persiapan buka shift offline); kirim ulang ID yang sama dari perangkat
  yang sama = idempoten dan selalu mengembalikan data asli (isian berbeda, mis. `openingFloat`, diabaikan). ID yang sudah dipakai
  perangkat/shift lain di tenant yang sama maupun tenant lain → 409 `ID_UNAVAILABLE` generik tanpa `details`, respons identik untuk
  kedua kasus (tidak membocorkan keberadaan ID lintas tenant, QA-E1-02 / PR #10; `ID_CONFLICT` deprecated). `opened_at` = jam server, tidak pernah diambil dari timestamp UUIDv7.
- `openingFloat` kosong → `outlet_shift_settings.default_opening_float`; diisi kasir (Rupiah ≥0) → nilai kasir disimpan.
- Hari usaha **hanya dibuat server**: `business_date` = tanggal lokal (`timezone`) dari `opened_at` server, dikurangi 1 hari bila
  jam lokal < `dayCutoff`; keduanya dibaca lewat facade `CoreIam.outletClock(tx, outletId)` (CORE_IAM-001), tidak membaca tabel `iam.*`. Upsert unik (outlet, `business_date`) aman untuk permintaan bersamaan. Hari berstatus `closed` → tolak.
- Satu transaksi: insert `business_day` (bila belum ada) + `shift` + `outbox_event` `ShiftOpened` v1.
- core-shift tidak mengimpor core-pos (BR-03-13); facade `CoreShift.currentShift` dipanggil core-pos, bukan sebaliknya.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** A·SNP `default_opening_float` Rp200.000 (non-default), Sari login di K1 tanpa shift **When** `GET /shifts/current` **Then** `{shift: null, defaultOpeningFloat: 200000}`; **When** `POST /shifts/open {id}` **Then** 201, `openingFloat` 200.000, `openedOffline=false`, `openedBy=Sari`, satu `ShiftOpened` di outbox pada transaksi yang sama; dengan `openingFloat: 150000` → tersimpan 150.000. Joko di A·KMG (default) → 0 | `open-shift.opening-float` |
| AC2 | **Given** jam server (palsu) per baris **When** buka shift **Then** `businessDate`: A·SNP (WIB, cutoff 05:00) `2026-12-02T21:30Z` (04:30 lokal) → **2026-12-02**; A·SNP `2026-12-02T22:00Z` (05:00) → **2026-12-03**; B·SNP (WITA, 04:00) `2026-12-02T20:30Z` (04:30) → **2026-12-03**; K1 dan K2 A·SNP membuka bersamaan → satu baris `business_day` | `open-shift.business-day` |
| AC3 | **Given** K1 punya shift `open` X (kas awal 200.000) **When** K1 kirim ulang `id=X` dengan `openingFloat: 50000` **Then** 200 shift X asli (kas awal 200.000, tanpa baris/event baru); **When** K1 kirim `id` lain **Then** 409 `SHIFT_ALREADY_OPEN {shiftId: X}`; **When** K2 kirim `id=X` **Then** 409 `ID_UNAVAILABLE` tanpa `details`; K2 dengan ID baru tetap bisa membuka shiftnya sendiri; hari usaha `closed` → 409 `BUSINESS_DAY_CLOSED`; UUIDv7 bertimestamp kemarin → `openedAt` tetap jam server | `open-shift.one-per-device` |
| AC4 | **Given** Bima (barista) **When** buka shift **Then** 403 `FORBIDDEN`. **Given** shift X milik tenant A **When** perangkat B memanggil `GET /shifts/current` **Then** tidak melihat X; **When** B mengirim `POST /shifts/open {id: X}` **Then** 409 `ID_UNAVAILABLE` tanpa `details`, body identik dengan respons K2 di AC3 (tanpa data A) dan shift X tidak berubah | `open-shift.tenant-isolation` |
| AC5 | **Given** login sukses dan `shift=null` **When** layar `/pos/shift/open` tampil di Chrome Android dan Safari iPad **Then** kas awal terisi Rp200.000 (format `Rp200.000`), bisa diubah lewat keypad angka, tombol "Buka Shift" mengarah ke kasir; ketuk ganda tetap satu shift (ID sama); offline → tombol nonaktif + pesan "Butuh koneksi" (E1); smoke di kedua profil | `e2e/pos-open-shift.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/shift/`)
| Endpoint (Bearer access token PIN) | Request (Zod, strict) | Respons |
|---|---|---|
| `GET /shifts/current` | — | `{ shift: Shift \| null, defaultOpeningFloat: Rupiah }` |
| `POST /shifts/open` · izin `shift.open` | `{ id: uuidv7, openingFloat?: Rupiah }` (`RupiahCodec`, CORE_CATALOG-001) | 201/200 `Shift` · 403 · 409 `SHIFT_ALREADY_OPEN` / `BUSINESS_DAY_CLOSED` / `ID_UNAVAILABLE` (generik, tanpa `details`) |
Kedua endpoint juga memakai kode umum CORE_IAM-001: 400 `VALIDATION`, 401 `UNAUTHENTICATED` / `DEVICE_REVOKED` / `DEVICE_INVALID`, 500 `INTERNAL`.
`Shift = { id, outletId, deviceId, businessDate: 'YYYY-MM-DD', openingFloat, openedBy, openedAt, openedOffline, status }`.
Event `ShiftOpened` v1: `{ shiftId, outletId, deviceId, businessDayId, businessDate, openingFloat, openedBy, openedAt }`.

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| shift.outlet_shift_settings | baca kas awal default | outlet |
| shift.business_day | upsert (unik outlet + tanggal), baca status | outlet |
| shift.shift | tulis (`opened_offline=false`, `business_day_id` server) | outlet |
| iam.outlet | baca `timezone`, `day_cutoff` lewat `CoreIam.outletClock` (tanpa join/akses tabel langsung) | outlet |
| platform.outbox_event | tulis `ShiftOpened` | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · **PR 1** (±260 baris non-test) | Kontrak (±40), fungsi murni `businessDateFor(openedAt, tz, cutoff)` + test (±30), use case OpenShift memakai `CoreIam.outletClock` + upsert hari usaha + outbox (±120), `GET /shifts/current` (±30), facade `CoreShift.currentShift(tx, deviceId)` untuk CORE_POS-002 (±30), test AC1–4 | `packages/contracts/src/shift/`, `apps/api/src/modules/core-shift/` (termasuk `index.ts`) |
| FE · **PR 2** (±220 baris non-test) | Layar buka shift + keypad nominal (±130), guard rute "wajib shift" untuk `/pos` (±40), MSW mock (±40), smoke AC5 | `apps/staff/src/routes/pos/shift/`, `apps/staff/src/features/shift/`, `apps/staff/src/mocks/` |
| DevOps | — (pakai pipeline PLATFORM-001/CORE_IAM-001) | — |
PR BE dan PR FE terpisah (METODE §Prinsip 4); PR FE mulai dari kontrak PR 1 dengan MSW. Bila salah satu PR melewati ±400 baris, story dipecah.

**Di luar scope:** buka shift offline, tutup shift (termasuk `ShiftTenderPort`, BR-03-13), kas masuk/keluar, cek status langganan `suspended` (BR-01-13), tutup hari.
