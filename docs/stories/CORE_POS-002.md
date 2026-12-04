# CORE_POS-002 — API buat order + bayar tunai (CreateCashOrder)
**Modul:** CORE_POS (+ facade `CoreDevice.nextReceiptSeq`) · **BP:** BP-04.S1, S3, S5, S6; BR-03-2, BR-04-1/2/3/4/10/12
· **Estimasi:** ≤1 hari agen · **Status:** Approved
**Dependensi:** PLATFORM-002, PLATFORM-003, CORE_IAM-001, CORE_SHIFT-001 (`CoreShift.currentShift`), CORE_CATALOG-001
(`CoreCatalog.variantsForSale`), CORE_POS-001 · **Dibutuhkan oleh:** CORE_POS-003 (kontrak dulu)
**Konteks (≤5):** `CLAUDE.md`, `BP-04`, `ERD.md` §4, `E1-seed.md`, `CORE_POS-001.md`.

**User story:** Sebagai kasir counter, saya mengirim item dan uang tunai yang diterima, lalu mendapat nomor nota, rincian pajak, dan
kembalian yang dihitung server sesuai setelan outlet, tanpa order ganda bila permintaan terkirim ulang.

## Aturan
- Server menghitung ulang harga dari `CoreCatalog.variantsForSale` (klien tidak mengirim harga) memakai `computeOrderTotals` +
  `applyCashRounding` (tunai).
- Order langsung `paid`; `payment.shift_id` = shift `open` perangkat; `business_date` = tanggal hari usaha shift itu; salinan nama,
  harga, `taxable`, dan setelan pajak (+ `tax_settings_version`) disimpan di order/baris (BR-04-2).
- Nomor nota `OUTLET-PERANGKAT-urut`, urut **minimal 4 digit** (`SNP-K1-0001`, setelah 9999 → `SNP-K1-10000`); `device.last_receipt_seq`
  dinaikkan atomik di transaksi yang sama; respons memuat `receiptSeq` agar POS menyimpannya (persiapan offline).
- Satu transaksi: rekaman idempotensi (PLATFORM-003, scope `pos.order.create_cash`) + order + baris + payment + nomor nota +
  outbox `OrderSubmitted` v1 dan `OrderPaid` v1. Validasi bisnis selesai sebelum ada tulisan.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** seed, Sari punya shift open di A·SNP·K1 **When** `POST /pos/orders` 1 Medium + 1 Large, `tendered` 100.000 **Then** 201, `receiptNo` `SNP-K1-0001`, `receiptSeq` 1, net 70.000, SC 3.500, PB1 7.350, pembulatan −350, `grandTotal` 80.500, `paid` 80.500, kembali 19.500; `OrderSubmitted` + `OrderPaid` di outbox. A·KMG (default) → 77.000; B·SNP (include) 2 Medium + 1 Large → 89.000, PB1 8.091, kembali 11.000 (`E1-seed.md`); kunci yang sama dikirim ulang → 1 order, header `Idempotent-Replayed: true` | `create-cash-order.totals` (`it.each`) |
| AC2 | **Given** K2 tanpa shift open → 409 `NO_OPEN_SHIFT`; `tendered` < `grandTotal` → 422 `INSUFFICIENT_TENDER`; Bima (barista) → 403; body berisi `unitPrice` → 400 (strict) **Then** tidak ada baris order, payment, event, maupun rekaman idempotensi yang tertulis | `create-cash-order.rejections` |
| AC3 | **Given** perangkat B·SNP **When** order dengan `variantId` milik A **Then** 422 `VARIANT_NOT_FOUND`; A dan B sama-sama boleh punya `SNP-K1-0001`; `withTenant(B)` membaca order A → 0 baris | `create-cash-order.tenant-isolation` |
| AC4 | **Given** varian diarsipkan setelah katalog diunduh **When** order memuatnya **Then** 422 `VARIANT_NOT_FOUND {variantIds}`; qty 0 atau 1.000 → 400 | `create-cash-order.catalog-guard` |

## Sketsa kontrak (`packages/contracts/src/pos/`)
| Bagian | Bentuk (Zod, strict) |
|---|---|
| Request `POST /pos/orders` · Bearer PIN · izin `pos.order.create` + `pos.payment.cash` · header `Idempotency-Key: uuidv7` | `{ serviceType: 'dine_in'\|'take_away', label?: string 1–40, lines: [{ variantId: uuid, qty: int 1–999 }] (1–100), payment: { kind: 'cash', tendered: Rupiah } }` |
| Respons 201 | `{ order: { id, receiptNo, receiptSeq, status: 'paid', businessDate, serviceType, label, lines: [{ lineNo, productName, variantName, unitPrice, qty, gross, discount, net }], totals: { gross, discount, net, taxableNet, serviceCharge, tax, rounding, grandTotal, paid }, taxSnapshot: OutletTaxSettings & { version }, payment: { id, amount, tendered, change }, createdAt } }` |
| Galat | 400 `VALIDATION` · 401 `UNAUTHENTICATED` / `DEVICE_REVOKED` / `DEVICE_INVALID` · 403 `FORBIDDEN` · 409 `NO_OPEN_SHIFT` · 422 `VARIANT_NOT_FOUND` / `INSUFFICIENT_TENDER {payable}` / `PAYMENT_METHOD_INACTIVE {kind}` (Tunai outlet nonaktif) · galat idempotensi PLATFORM-003 · 500 `INTERNAL` (mis. setelan pajak outlet hilang, perangkat tidak aktif saat mengambil nomor nota) |
| Facade `core-device/index.ts` | `CoreDevice.nextReceiptSeq(tx, deviceId) → { outletId, deviceCode, seq }` — `UPDATE … RETURNING` atomik (mengunci baris perangkat sampai transaksi selesai; rollback ikut mengembalikan urut). Pemanggil wajib mencocokkan `outletId` dengan outlet token; kode outlet diambil terpisah lewat `CoreIam.outletCode(tx, outletId)` (kode outlet milik core-iam, bukan core-device). Perangkat tidak ada/tidak `active` → `DeviceNotUsableError` (500, tanpa nomor nota) |
| Event v1 | `OrderSubmitted { orderId, outletId, businessDate, lines: [{ orderLineId, productId, variantId, qty }] }` · `OrderPaid { orderId, outletId, shiftId, businessDate, grandTotal, taxTotal, serviceCharge, rounding, payments: [{ kind, amount }] }` |
Semua uang di JSON memakai `RupiahCodec`/`SignedRupiahCodec` dari CORE_CATALOG-001 (integer ≤ `RUPIAH_MAX` ↔ `bigint`; mis. `rounding` memakai `SignedRupiahCodec`); `bigint` di DB.

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.order, order_line, payment | tulis (insert saja) | outlet |
| pos.outlet_tax_settings, outlet_payment_method | baca (`cash` aktif) | outlet |
| platform.idempotency_record, outbox_event | tulis | tenant |
| catalog.product, variant | baca lewat `CoreCatalog.variantsForSale` | tenant |
| shift.shift, business_day | baca lewat `CoreShift.currentShift` | outlet |
| device.device | tulis `last_receipt_seq` lewat `CoreDevice.nextReceiptSeq` | outlet |
| iam.outlet, user_outlet_role, role_permission | baca `code` lewat `CoreIam.outletCode`; izin lewat `CoreIam.hasPermission` | tenant / outlet |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±330 baris non-test) | Kontrak **dulu** (±70, dibagikan ke CORE_POS-003), use case CreateCashOrder + repository + pemetaan totals → kolom (±200), `CoreDevice.nextReceiptSeq` (±30), controller + event (±30), test AC1–4 | `packages/contracts/src/pos/` (kecuali `pricing*`), `apps/api/src/modules/core-pos/` (kecuali `api/catalog.controller.ts` dan `infra/tax-settings.repository.ts`), `apps/api/src/modules/core-device/index.ts` + `application/` |
| FE | — (layar: CORE_POS-003) | — |
| DevOps | — | — |

`core-pos.module.ts` dan repository `outlet_tax_settings` dibuat oleh CORE_CATALOG-001; story ini hanya memakainya (menambah provider CreateCashOrder ke modul, repository tidak diubah).

**Di luar scope:** `GET /pos/catalog` (CORE_CATALOG-001), diskon, modifier, open bill, QRIS/EDC/split, void/refund, cetak struk,
sinkron offline, KDS, harga/ketersediaan per outlet.
