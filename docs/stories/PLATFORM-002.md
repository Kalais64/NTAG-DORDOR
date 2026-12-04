# PLATFORM-002 — Schema catalog/pos/shift + GRANT append-only + seed lengkap
**Modul:** schema Drizzle core-catalog, core-pos, core-shift (+ GRANT lintas schema) · **BP:** BP-01.S3, BP-02.S1–S2, BP-03.S2, BP-04.S1/S5 (data)
· **Estimasi:** ≤1 hari agen · **Status:** Approved
**Dependensi:** PLATFORM-001 · **Dibutuhkan oleh:** CORE_SHIFT-001, CORE_CATALOG-001, CORE_POS-002
**Konteks (≤5):** `CLAUDE.md` (aturan wajib), `docs/data/ERD.md` §1, §4–5, `docs/stories/E1-seed.md`, `PLATFORM-001.md`.

**User story:** Sebagai pemilik platform, saya ingin tabel katalog, transaksi, dan shift memakai pagar isolasi yang sama dan tidak bisa
dihapus oleh aplikasi, agar data penjualan kafe aman dan dapat diaudit.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** migrasi PLATFORM-002 diterapkan **When** test PLATFORM-001 (`rls-catalog`, `tenant-isolation`, `with-tenant`) dijalankan ulang **Then** lulus tanpa diubah dan mencakup 12 tabel baru (daftar dari katalog Postgres; migrasi `0002_catalog_pos_shift.sql`) | test PLATFORM-001 |
| AC2 | **Given** role `app` **Then** tidak punya DELETE pada `pos.order`, `pos.order_line`, `pos.payment`, `shift.shift`, `shift.business_day`, `platform.audit_log`; tidak punya UPDATE pada `platform.audit_log`; `platform.platform_setting` hanya SELECT; `platform.tenant` hanya SELECT dan hanya baris tenant konteks | `grants.int.test.ts` |
| AC3 | **Given** DB kosong **When** seed E1 (bagian 1 + 2) dijalankan 2× **Then** jumlah baris per tabel sama dengan `E1-seed.md`; outlet `SNP` ada di A dan B; membuat `SNP` kedua di A ditolak; setelan pajak/shift A·SNP dan B·SNP sesuai nilai non-default di seed | `seed-e1.int.test.ts` |
| AC4 | **Given** schema **Then** kolom uang bertipe `bigint`, kuantitas `numeric(14,4)`, tidak ada kolom `real`/`double precision` di schema modul mana pun; (outlet, `business_date`) unik; satu shift `open` per perangkat; `receipt_no` unik per outlet | `schema-types.int.test.ts` |

## Dampak data (12 tabel, atribut: `ERD.md` §4)
| Schema | Tabel | Level | Unik / catatan |
|---|---|---|---|
| catalog | category, product, variant | tenant | `product.taxable` (true); varian `base_price` Rupiah ≥0 |
| catalog | catalog_version | outlet | unik (outlet); dibuat lazy oleh core-catalog (ERD §3) |
| pos | outlet_tax_settings, outlet_payment_method | outlet | satu settings per outlet, `version` int |
| pos | order, order_line, payment | outlet | insert saja untuk `app` (koreksi lewat status) |
| shift | outlet_shift_settings, business_day, shift | outlet | (outlet, `business_date`) unik; satu shift `open` per device |
Relasi lintas schema hanya ID tanpa FK (ERD §1); FK dalam modul menyertakan cakupan (`order_line`/`payment` → `order`,
`shift` → `business_day` lewat `(tenant_id, outlet_id, id)`, ERD §1). Seed bagian 2: katalog, setelan pajak & shift, metode bayar `cash`.
**Kontrak:** tidak ada endpoint. Enum skema (`sc_base`, `cash_rounding_mode`, status) sama dengan `OutletTaxSettings` di CORE_POS-001.

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE | Schema Drizzle 3 modul, migrasi + policy RLS + GRANT/REVOKE, seed bagian 2, test AC2–4 | `apps/api/src/modules/core-catalog/infra/`, `core-pos/infra/`, `core-shift/infra/`, `apps/api/drizzle/`, `apps/api/src/seed/` |
| FE | — | — |
| DevOps | — (pakai pipeline PLATFORM-001) | — |

**Di luar scope:** modifier, outlet_price, receipt_counter, order_discount, cash_movement, payment_credential, view `reporting.*`.
