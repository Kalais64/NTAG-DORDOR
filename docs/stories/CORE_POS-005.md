# CORE_POS-005 — Form setelan pajak & service charge outlet (satu form, berlaku untuk order baru)
**Modul:** CORE_POS · **BP:** BP-01.S3; BR-01-7, BR-01-8, BR-04-3/4/16 · **Backlog:** G1-5 (U4) · **Estimasi:** ≤1 hari agen · **Status:** Draft (re-review)
**Dependensi:** CORE_IAM-010 (`@PermissionScope({scope:'outlet'})`, izin baca `iam.outlet.settings.view`), CORE_IAM-005 (sesi backoffice, `/bo/me`), CORE_POS-004 (baris setelan bawaan), PLATFORM-006 (`outbox.add`), PLATFORM-011 (audit),
CORE_IAM-002 (registry izin), CORE_POS-001 (`OutletTaxSettingsSchema`, `computeOrderTotals`) · **Dibutuhkan oleh:** CORE_POS-006, CORE_IAM-009, CORE_SHIFT-002 (halaman setelan yang sama), F1-OFF (snapshot `tax.version`, riwayat pajak)
**Konteks (≤5):** `CLAUDE.md`, `BP-01` (BR-01-7/8), `ERD.md` §4–5, `CORE_POS-001.md`, `CORE_IAM-005.md`.

**User story:** Sebagai Owner, saya meninjau dan mengubah semua setelan PB1 dan service charge outlet dalam satu form dengan contoh nota yang
langsung berubah, agar struk sesuai aturan daerah saya, dan perubahan hanya berlaku untuk order baru.

## Aturan
- Kedua route `{scope:'outlet', outletParam:'outletId'}` (CORE_IAM-010). `GET` butuh `iam.outlet.settings.view` (bawaan Owner & Manager,
  CORE_IAM-010; Manager melihat hanya-baca); `PUT` butuh `pos.settings.manage` (bawaan Owner; didaftarkan core-pos di registry izin CORE_IAM-002);
  `canEdit` = memegang `pos.settings.manage` di outlet itu.
- `PUT` mengirim **seluruh** `OutletTaxSettings` (CORE_POS-001, strict) + `version` yang sedang dilihat (kunci optimistik): `UPDATE … WHERE
  outlet_id = ? AND version = ?` atomik → `version`+1; 0 baris → 409 `VERSION_CONFLICT {current}`. Isi sama dengan yang tersimpan → 200 tanpa
  menaikkan versi, tanpa audit/event.
- Rentang = Katalog setelan ERD §5 / BR-01-7 (PB1 0–10%, SC 0–100%, pembulatan nonaktif/ke bawah dengan kelipatan 100/500/1.000). Di luar rentang → 400.
- Satu transaksi: update + **`pos.tax_settings_history`** (isi sebelum perubahan + versi lama, append-only, `ON CONFLICT DO NOTHING`; ERD §3,
  dibaca sinkron offline F1-OFF untuk menghitung ulang order versi lama, ADR-003 #6) + audit `pos.tax_settings.update` (before/after) + outbox `TaxSettingsChanged@1 {outletId, version}`.
  **Konsumen = relay SSE saja:** didaftarkan di `EVENT_REGISTRY` sebagai `define(TAX_SETTINGS_CHANGED, { emitter: 'core-pos', sse:
  sseRef(TaxSettingsChangedV1Schema, 'outletId') })` dengan `listeners` kosong, jadi tanpa handler job, tanpa entri `listeners`/`EDGES` (tidak ada
  modul yang bereaksi di server); POS yang menerima SSE mengambil ulang snapshot (ETag, ADR-003 #2). Modul lain yang kelak perlu bereaksi
  menambah dirinya ke `listeners` + `EDGES` di story-nya. Order yang sudah ada menyimpan salinan setelan + `tax_settings_version`
  (BR-04-2) sehingga tidak berubah; order berikutnya memakai versi baru.
- **Kerangka halaman (FE, dipakai CORE_POS-006, CORE_IAM-009, CORE_SHIFT-002):** hanya story ini yang menyentuh file route
  `/backoffice/outlets/:outletId/settings`. Route merender bagian dari registry `features/outlet-settings/sections/`: setiap bagian = satu berkas
  `<nama>.section.tsx` yang mengekspor `section = { id, order, title, Component }`, dikumpulkan lewat `import.meta.glob('./*.section.tsx', { eager: true })`
  (urut `order`), sehingga story lain cukup menambah satu berkas bagian tanpa mengubah route atau berkas indeks bersama. Pemilih outlet, status
  muat/galat, dan pesan 403 ada di kerangka; tiap bagian memuat datanya sendiri (TanStack Query) dan punya tombol Simpan sendiri.
- FE: input persen (maks 2 desimal, 10 → 1000 bp, 5,5 → 550 bp); contoh nota memanggil `computeOrderTotals` + `applyCashRounding` lokal (tanpa
  request) untuk keranjang contoh Rp100.000 dan menampilkan DPP, SC, PB1, pembulatan, total; teks bantuan: outlet di bawah ambang PBJT daerah
  memakai PB1 0% (BR-01-7); sesudah simpan: "Berlaku untuk order baru mulai sekarang".

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** A·KMG default (`version` 1) dan Rina (Owner) login backoffice **When** `PUT /outlets/{KMG}/tax-settings` include, PB1 10%, SC 5%, setelah diskon, SC kena PB1, pembulatan ke bawah 500, `version: 1` **Then** 200 `version` 2, 1 audit before/after, 1 `TaxSettingsChanged@1` (diteruskan ke stream SSE KMG sebagai ref `{outletId}`, tanpa `processed_event`/handler), 1 `tax_settings_history` (`version` 1, isi default); `taxSettingsAt(KMG, 1)` = default, `taxSettingsAt(KMG, 2)` = setelan baru, `taxSettingsAt(KMG, 9)` → setelan kini; `app` UPDATE/DELETE riwayat → ditolak; order KMG yang dibuat sebelumnya tetap `tax_settings_version` 1, order berikutnya `price_includes_tax` true + versi 2 dengan total = `computeOrderTotals` | `tax-settings.update` |
| AC2 | **Given** `version` 2 **When** PUT `taxBp` 1100 atau `cashRoundingUnit` 200 → 400; `version: 1` → 409 `VERSION_CONFLICT {current}`; dua PUT paralel ber-`version` 2 → satu 200, satu 409; PUT isi sama → 200, versi tetap, tanpa audit/event/riwayat; PUT 409 → tanpa riwayat | `tax-settings.validation`, `tax-settings.concurrency` |
| AC3 | **Isolasi & izin.** **Given** Mila (Manager SNP) **Then** GET SNP 200 `canEdit` false, PUT → 403, `iam.outlet.settings.view` Mila dicabut operator → GET SNP 403, GET KMG (tidak ditugaskan) → 403; token PIN kasir → 401; Rina (A) GET/PUT `outletId` B·SNP → 404, setelan B tidak berubah; event, audit, dan riwayat ber-`tenant_id` A; `withTenant(B)` tidak melihat riwayat A | `tax-settings.authz`, `tax-settings.tenant-isolation` |
| AC4 | **Given** halaman setelan outlet bagian "Pajak & service charge" di Chrome Android (tablet + HP) dan Safari iPad **When** Owner mengubah tarif/opsi **Then** contoh nota berubah tanpa request (<100 ms); simpan menampilkan konfirmasi "Berlaku untuk order baru"; 409 menampilkan "Setelan diubah orang lain, muat ulang"; Manager melihat form hanya-baca. Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-tax-settings.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/pos/tax-settings.ts`) · Bearer backoffice
| Endpoint | Request (Zod strict) | Respons |
|---|---|---|
| `GET /outlets/{outletId}/tax-settings` · izin `iam.outlet.settings.view` | — | 200 `{ settings: OutletTaxSettings, version: int, canEdit: boolean }` · 403 · 404 |
| `PUT /outlets/{outletId}/tax-settings` · izin `pos.settings.manage` | `{ settings: OutletTaxSettings, version: int ≥1 }` | 200 `{ settings, version }` · 400 · 403 · 404 · 409 `VERSION_CONFLICT {current: {settings, version}}` |
| Event | `TaxSettingsChangedV1Schema { outletId, version }` · registry: `sse: sseRef(…, 'outletId')`, `listeners: []` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.outlet_tax_settings | baca / tulis (`version`+1) | outlet |
| pos.tax_settings_history (baru; RLS + FORCE, `app` SELECT/INSERT saja) | tulis (versi yang digantikan) · baca `taxSettingsAt` | outlet |
| platform.audit_log, outbox_event | tulis | tenant (+outlet) |
| iam.user_outlet_role, role_permission | baca lewat guard `PermissionPort` (CORE_IAM-010) dan `CoreIam.hasPermission` (`canEdit`) | outlet / tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±180 baris non-test) | Kontrak + skema event (±30), migrasi + repository `tax_settings_history` + `taxSettingsAt` (±30), use case get/update + kunci optimistik (±60), controller + izin + audit + outbox (±50), izin di registry core-pos + matriks test registry (±10), test AC1–3 | `apps/api/drizzle/`, `packages/contracts/src/pos/`, `packages/contracts/src/events/`, `packages/contracts/src/iam/permission.ts`, `apps/api/src/modules/core-pos/` (kecuali `domain/pricing`; termasuk registry izinnya), `apps/api/src/permission-registry.test.ts` (diserialkan: satu PR penambah izin per waktu) |
| FE · PR 2 (±250 baris non-test) | Route `/backoffice/outlets/:outletId/settings` + kerangka registry bagian (satu-satunya PR yang menyentuh file route) + berkas bagian pajak + contoh nota, MSW, smoke AC4 | `apps/staff/src/routes/backoffice/`, `apps/staff/src/features/outlet-settings/` (kerangka + `sections/`), `apps/staff/src/mocks/` |
| QA | Manipulasi `outletId`, nilai di luar rentang lewat API langsung, balapan versi | `tests/security/` |

**Di luar scope:** penegakan hanya-baca tenant `suspended` (guard umum, BR-01-13), riwayat perubahan di UI, tarif PB1 per produk (cukup `taxable`),
perubahan setelan untuk open bill yang sudah berjalan (open bill memakai setelan saat dibuat).
