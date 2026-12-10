# CORE_POS-006 — Setelan metode bayar outlet (aktif, wajib referensi, label)
**Modul:** CORE_POS · **BP:** BP-01.S3, BP-01.S7; BR-01-8, BR-04-7 · **Backlog:** G1-5b (B7; dipecah 8 Des per modul pemilik: profil &
struk → CORE_IAM-009, shift → CORE_SHIFT-002, `autoPrint` → G1-10) · **Estimasi:** ≤0,5 hari agen · **Status:** Draft (re-review)
**Dependensi:** CORE_IAM-010 (`@PermissionScope({scope:'outlet'})`, izin baca `iam.outlet.settings.view`), CORE_POS-005 (kerangka halaman setelan), CORE_POS-004 (baris bawaan), CORE_IAM-005, CORE_IAM-002 (registry izin), PLATFORM-011
· **Dibutuhkan oleh:** onboarding pilot (Owner meninjau metode bayar sekali), F1-POS QRIS statis/EDC
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `ERD.md` §4–5, `CORE_POS-005.md`, `CORE_POS-004.md`.

**User story:** Sebagai Owner, di halaman setelan outlet saya memilih metode bayar yang dipakai kasir, apakah QRIS statis/EDC wajib nomor
referensi, dan nama tampilnya, tanpa meminta operator.

## Aturan
- Bagian "Metode bayar" (berkas `features/outlet-settings/sections/`, kerangka CORE_POS-005). Bearer backoffice, kedua route
  `{scope:'outlet', outletParam:'outletId'}` (CORE_IAM-010); `PATCH` butuh `pos.settings.manage` (izin yang sama dengan pajak, bawaan Owner,
  registry core-pos); `GET` butuh `iam.outlet.settings.view` (bawaan Owner & Manager), `canEdit` = memegang `pos.settings.manage` di outlet itu.
- Per metode: `isActive`, `requiresReference` (berlaku untuk `qris_static`, `edc`, dan agregator `gofood`/`grabfood`/`shopeefood` — nomor
  pesanan ojol, bawaan `true` sesuai `DEFAULT_PAYMENT_METHODS` di `packages/contracts/src/pos/payment-method.ts`; `cash` → 422 `NOT_APPLICABLE`),
  `label` 1–30 (di-trim).
  `cash` tidak bisa dinonaktifkan → 422 `CASH_ALWAYS_ACTIVE` (jalur offline, ADR-003). `qris_dynamic` tidak tampil sampai integrasi Midtrans;
  aggregator (`gofood`/`grabfood`/`shopeefood`) tampil nonaktif dan boleh diaktifkan sebagai jenis bayar manual (kasir mencatat pesanan ojol
  tanpa integrasi, praktik umum POS kafe); integrasi pesanan tetap milik MOD_DELIVERY (Fase 3), core-pos tidak membaca status modul.
- Satu transaksi per `PATCH`: update + audit `pos.payment_method.update` (before/after). Isi sama → 200 tanpa audit. Tanpa event outbox: POS
  mengambil daftar metode lewat ETag snapshot saat login dan tiap 5 mnt (ADR-003 #2). Order yang sudah dibayar tidak berubah.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** metode bawaan G1-4 di A·SNP, Rina (Owner) **When** `PATCH` QRIS `isActive: false`, lalu EDC `requiresReference: false`, `label: 'Kartu Debit'` **Then** 200 + 2 audit before/after; `GET /pos/snapshot` SNP tanpa QRIS, EDC berlabel baru tanpa wajib referensi; PATCH isi sama → 200 tanpa audit | `payment-methods.update` |
| AC2 | **When** menonaktifkan `cash` → 422 `CASH_ALWAYS_ACTIVE`; `requiresReference` pada `cash` → 422 `NOT_APPLICABLE`; label 31 karakter → 400; mengaktifkan `gofood` (modul delivery nonaktif) → 200 dan tampil di snapshot POS sebagai jenis bayar manual dengan wajib no. referensi (bawaan); `gofood` `requiresReference: false` → 200 | `payment-methods.validation` |
| AC3 | **Izin & isolasi tenant.** **Given** Mila (Manager SNP) **Then** GET SNP 200 `canEdit` false, PATCH → 403, GET KMG (tidak ditugaskan) → 403; `iam.outlet.settings.view` Mila dicabut operator → GET SNP 403; token PIN → 401; Rina (A) memakai `outletId`/`methodId` milik B·SNP → 404, metode B tidak berubah; `methodId` milik outlet KMG lewat path SNP → 404 | `payment-methods.authz`, `payment-methods.tenant-isolation` |
| AC4 | **Given** bagian "Metode bayar" di Chrome Android (tablet + HP) dan Safari iPad **Then** sakelar per metode (Tunai terkunci aktif dengan keterangan "Selalu aktif untuk mode offline"), sakelar "Wajib no. referensi" untuk QRIS/EDC/GoFood/GrabFood/ShopeeFood, isian label, tombol Simpan bagian; Manager melihat hanya-baca; target ketuk ≥44 px. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-payment-methods.spec.ts` |

## Sketsa kontrak (memperluas `packages/contracts/src/pos/payment-method.ts` yang sudah memuat `DEFAULT_PAYMENT_METHODS`; bukan berkas baru) · Bearer backoffice
| Endpoint | Request (Zod strict) | Respons |
|---|---|---|
| `GET /outlets/{outletId}/payment-methods` · izin `iam.outlet.settings.view` | — | `{ methods: [{ id, code, kind, label, isActive, requiresReference }], canEdit }` · 403 · 404 |
| `PATCH /outlets/{outletId}/payment-methods/{methodId}` · izin `pos.settings.manage` | `{ isActive?, requiresReference?, label? }` (≥1 field) | 200 metode · 400 · 403 · 404 · 422 `CASH_ALWAYS_ACTIVE` / `NOT_APPLICABLE` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.outlet_payment_method (`is_active`, `requires_reference`, `label`) | baca / tulis | outlet |
| platform.audit_log | tulis | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±120 baris non-test) | Kontrak di `payment-method.ts` (±25), use case get/patch + validasi + audit (±60), controller + izin (±25), test AC1–3 | `packages/contracts/src/pos/payment-method.ts`, `apps/api/src/modules/core-pos/` |
| FE · PR 2 (±150 baris non-test) | Berkas bagian "Metode bayar" (didaftarkan otomatis ke kerangka CORE_POS-005, tanpa menyentuh route), MSW, smoke AC4 | `apps/staff/src/features/outlet-settings/sections/`, `apps/staff/src/mocks/` |
| QA | `methodId` lintas outlet/tenant, nonaktifkan `cash` lewat API langsung | `tests/security/` |

**Di luar scope:** profil & struk (CORE_IAM-009), setelan shift (CORE_SHIFT-002), cetak otomatis (G1-10), kunci Midtrans BYO (pasca-pilot),
tambah metode bayar baru, kedaluwarsa QRIS dinamis, penegakan hanya-baca tenant `suspended`.
