# CORE_POS-004 — Setelan bawaan outlet baru: handler `OutletCreated` (pajak, metode bayar, shift)
**Modul:** CORE_POS (handler `core-pos.outlet-defaults`) + CORE_SHIFT (handler `core-shift.outlet-defaults`) · **BP:** BP-01.S2, S3, S7; BR-01-7, BR-04-7
· **Backlog:** G1-4 (temuan review CORE_POS-002/CORE_CATALOG-001: outlet baru tanpa metode Tunai) · **Estimasi:** ≤0,5 hari agen · **Status:** Approved (#17)
**Dependensi:** CORE_IAM-004 (skema `OutletCreated@1`), PLATFORM-007 (worker), PLATFORM-009 (field `listeners`; wajib sebelum pendengar pertama) ·
**Dibutuhkan oleh:** G1-5/G1-5b (form setelan), G1-3 (outlet siap transaksi)
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `ERD.md` §4–5, `PLATFORM-007.md`, `CORE_IAM-004.md`.

**User story:** Sebagai Owner, saat outlet baru dibuat saya ingin pajak, metode bayar, dan setelan shift sudah terisi nilai umum kafe
Indonesia, agar kasir bisa langsung bertransaksi tunai dan saya cukup meninjau, bukan mengisi dari nol.

## Aturan
- Dua handler terpisah (satu per modul pemilik data, tepi `CORE_POS → CORE_IAM` dan `CORE_SHIFT → CORE_IAM`), masing-masing idempoten dua lapis:
  `processed_event` (PLATFORM-007) + `INSERT … ON CONFLICT DO NOTHING` pada kunci unik, sehingga putar ulang manual pun tidak menggandakan.
- **core-pos:** `outlet_tax_settings` = default ERD §5 / BR-01-7 (exclude, PB1 10%, SC 0% setelah diskon, SC kena PB1, tanpa pembulatan,
  kelipatan 100, `version = 1`). `outlet_payment_method` 6 baris (F7): `cash` Tunai aktif · `qris_static` QRIS dan `edc` EDC aktif,
  `requires_reference` ya · `gofood`, `grabfood`, `shopeefood` (`kind = aggregator`) nonaktif. Nilai = konstanta di contracts
  (`DEFAULT_TAX_SETTINGS`, `DEFAULT_PAYMENT_METHODS`), satu sumber dengan seed.
- **Kolom `code` belum ada di migrasi** (`pos.outlet_payment_method` 0002 tanpa `code`, padahal ERD §4 menjadikannya kunci seed): migrasi baru
  menambah `code text` + `CHECK (code ~ '^[a-z0-9_]{2,30}$')` + unik (`tenant_id, outlet_id, code`). Backfill baris lama: `code` = `kind`;
  bila satu outlet punya >1 baris dengan `kind` sama, baris kedua dst. diberi sufiks urut `_2`, `_3` … (urut `created_at, id`), lalu `NOT NULL`.
- **Pendengar:** story ini menambah `CORE_POS`, `CORE_SHIFT` ke `listeners` `OutletCreated@1` di katalog event (field dari PLATFORM-009,
  skema dari CORE_IAM-004), bersama handlernya.
- **core-shift:** `outlet_shift_settings` = default ERD §5 (kas awal Rp0, toleransi Rp10.000, batas kas keluar Rp100.000, hitung buta ya,
  jeda tutup hari 60 mnt), konstanta `DEFAULT_SHIFT_SETTINGS`.
- Pembuatan awal oleh sistem tidak diaudit (bukan perubahan setelan; jejaknya `OutletCreated` + `processed_event`). Perubahan berikutnya diaudit di G1-5/G1-5b.
- **Gagal tertutup bila belum siap:** order/bayar di outlet tanpa `outlet_tax_settings` atau tanpa metode `cash`, dan buka shift tanpa
  `outlet_shift_settings` → 409 `OUTLET_NOT_READY` (menggantikan 500 `TaxSettingsNotFoundError`), tanpa nilai tebakan.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** `OutletCreated@1` outlet KMG tenant A terbit **When** kedua handler berjalan **Then** 1 `outlet_tax_settings` (nilai default, `version 1`), 6 `outlet_payment_method` (3 aktif, 3 aggregator nonaktif, `code` sesuai), 1 `outlet_shift_settings` default, 2 `processed_event` | `outlet-defaults.handlers` |
| AC2 | **Given** job yang sama dikirim ulang, atau `processed_event` dihapus fixture lalu handler dijalankan lagi **Then** tidak ada baris ganda; baris yang sudah diubah Owner (mis. PB1 0%) tidak ditimpa | `outlet-defaults.idempotent` |
| AC3 | **Isolasi tenant.** **Given** `OutletCreated` milik A **Then** semua baris ber-`tenant_id` A; job dipalsukan `tenantId = B` → tidak ada baris di A/B (PLATFORM-007 AC3); handler A tidak membaca/menulis setelan outlet B walau kode outlet sama | `outlet-defaults.tenant-isolation` |
| AC4 | **Given** outlet KMG dibuat tetapi handler core-pos belum berjalan **When** kasir KMG `POST /pos/orders` **Then** 409 `OUTLET_NOT_READY`, tanpa order/`idempotency_record`; buka shift tanpa setelan shift → 409 `OUTLET_NOT_READY`; setelah handler → 201/200 | `outlet-not-ready.e2e` |
| AC5 | **Given** migrasi baru di DB berisi seed E1 **Then** metode Tunai E1 ber-`code = cash`, unik (`tenant_id, outlet_id, code`) berlaku, order tunai E1 tetap lulus; fixture dua baris `kind = edc` di satu outlet → `edc` dan `edc_2`, migrasi tidak gagal; `INSERT` `code = 'Tunai'` atau `'x'` → ditolak CHECK; `CORE_POS` dan `CORE_SHIFT` tercatat pendengar `OutletCreated@1` di katalog (test PLATFORM-009 lulus) | `migration.payment-method-code`, test E1 yang ada |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| contracts | `DEFAULT_TAX_SETTINGS` (`pos/tax-settings.ts`), `DEFAULT_PAYMENT_METHODS: { code, kind, label, isActive, requiresReference }[]` (`pos/payment-method.ts`), `DEFAULT_SHIFT_SETTINGS` (`shift/`) · galat 409 `OUTLET_NOT_READY` |
| Handler | `@OutboxHandler({ event: 'OutletCreated@1', name: 'core-pos.outlet-defaults', module: 'CORE_POS' })` · `…'core-shift.outlet-defaults', module: 'CORE_SHIFT'` |
| Endpoint / event baru | tidak ada |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.outlet_tax_settings, pos.outlet_payment_method (+kolom `code`, unik) | tulis (`ON CONFLICT DO NOTHING`) | outlet |
| shift.outlet_shift_settings | tulis (`ON CONFLICT DO NOTHING`) | outlet |
| platform.processed_event, outbox_event | tulis / baca | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±190 baris non-test) | Konstanta + `OUTLET_NOT_READY` di contracts (±40), migrasi `code` + CHECK + backfill sufiks (±30), handler core-pos (±50), handler core-shift (±30), pemetaan 409 di order & buka shift (±25), seed memakai konstanta (±15), pendengar di katalog (±5), test AC1–5 | `packages/contracts/src/pos/`, `packages/contracts/src/shift/`, `packages/contracts/src/events/`, `packages/contracts/src/common/http.ts`, `apps/api/drizzle/`, `apps/api/src/modules/core-pos/`, `apps/api/src/modules/core-shift/`, `apps/api/src/seed/` |
| FE (±20 baris) | Pesan `OUTLET_NOT_READY` di POS ("Outlet belum siap, hubungi Owner") | `apps/staff/src/features/order/` |
| DevOps | — | — |

**Di luar scope:** form setelan pajak (G1-5) dan halaman setelan Owner (G1-5b), rute cetak bawaan (G1-10), kunci Midtrans, setelan modul opsional;
memproses ulang outlet yang dibuat sebelum handler terpasang (tidak dilakukan; outlet seed sudah memakai konstanta yang sama).
