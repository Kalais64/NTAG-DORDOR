# Peta Proses Bisnis — Seduhin
_2026-12-01 · business-analyst · sumber: dokumen Planning & Feasibility (9 BP), `docs/KEPUTUSAN.md`, riset di bawah._

| BP | Proses | Modul utama | Fase |
|---|---|---|---|
| [BP-01](BP-01-tenant-outlet-provisioning.md) | Tenant & Outlet Provisioning | platform, CORE_IAM, core-device | 1 |
| [BP-02](BP-02-catalog-recipe-sync.md) | Master Catalog & Recipe Sync | CORE_CATALOG (+MOD_INVENTORY) | 1 (resep: 2) |
| [BP-03](BP-03-shift-cash-control.md) | Shift & Cash Control | CORE_SHIFT | 1 |
| [BP-04](BP-04-order-to-cash.md) | Order-to-Cash Multi-Channel | CORE_POS (+TABLE_QR, CRM, DELIVERY) | 1 |
| [BP-05](BP-05-kitchen-bar-fulfillment.md) | Kitchen & Bar Fulfillment | MOD_KDS, core-device | 1 |
| [BP-06](BP-06-inventory-stock-control.md) | Inventory Consumption & Stock Control | MOD_INVENTORY | 2 |
| [BP-07](BP-07-procure-to-pay.md) | Procure-to-Pay | MOD_PROCUREMENT | 2 |
| [BP-08](BP-08-customer-retention-promotion.md) | Customer Retention & Promotion | MOD_CRM | 2 |
| [BP-09](BP-09-eod-financial-reporting.md) | End-of-Day & Financial Reporting | CORE_REPORT (+MOD_ACCOUNTING) | 1 (akuntansi: 3) |

## Konvensi
- Langkah diberi ID `BP-XX.Sn`; dipakai di `docs/data/ERD-traceability.md`. Aturan bisnis `BR-XX-n`.
- Level data: **platform** (lintas tenant), **tenant** (= brand), **outlet** (= cabang). Detail: `docs/data/ERD.md`.
- Modul inti selalu aktif. Modul opsional aktif **per outlet**; handler event melewati outlet yang modulnya nonaktif
  dan **tidak ada backfill** event saat modul nanti diaktifkan.
- Uang = Rupiah utuh. Kuantitas = desimal 4 digit. Semua waktu disimpan UTC, ditampilkan di zona waktu outlet.
- Nilai kebijakan yang bisa berbeda antar kafe adalah **setelan** dengan default hasil riset: ditulis "default X, dapat diatur
  <peran> per <level>, rentang …". Daftar lengkap & rumah datanya: `docs/data/ERD.md` §5. Nilai bertanda "(aturan sistem)" tidak bisa diatur.

## Module Dependency Matrix (aktivasi per outlet)
| Modul | Butuh aktif | Catatan |
|---|---|---|
| MOD_TABLE_QR, MOD_KDS, MOD_CRM, MOD_DELIVERY | CORE_POS (selalu aktif) | — |
| MOD_INVENTORY | CORE_CATALOG (selalu aktif) | — |
| MOD_PROCUREMENT | MOD_INVENTORY | Inventory tidak bisa dimatikan selama Procurement aktif |
| MOD_ACCOUNTING | MOD_INVENTORY | HPP butuh biaya konsumsi stok |

## Katalog domain event lintas modul (lewat outbox)
Arah: modul inti memancarkan event; modul opsional mendengar event inti dan menulis ke inti hanya lewat **facade** inti
(mis. `CorePos.applyDiscount`, `CorePos.attachCustomer`, `CorePos.createOrder`, `CorePos.markLinesReady/Served`).
Modul inti tidak pernah mendengar event modul opsional.

| Event | Pemancar | Pendengar |
|---|---|---|
| `TenantProvisioned`, `OutletCreated` | platform / core-iam | core-pos (setelan pajak & metode bayar default), core-shift (setelan shift default) |
| `OutletModuleChanged`, `TaxSettingsChanged` | platform / core-pos | cache ModuleGuard, POS (snapshot), audit |
| `DevicePaired`, `DeviceRevoked` | core-device | core-iam (cabut sesi perangkat), core-pos (flag sinkron) |
| `CatalogChanged` | core-catalog | POS offline snapshot, mod-delivery, mod-table-qr |
| `ShiftOpened`, `ShiftClosed`, `CashMovementRecorded` | core-shift | core-report, mod-accounting |
| `OrderSubmitted`, `OrderLineVoided`, `OrderVoided` | core-pos | mod-kds, mod-crm (lepas promo), mod-table-qr |
| `OrderPaid`, `OrderRefunded` | core-pos | mod-kds, mod-inventory, mod-crm, mod-accounting, mod-table-qr, core-report |
| `OrderReady`, `OrderServed` | core-pos | mod-table-qr (status pesanan QR), mod-delivery (siap diambil driver) |
| `PrintJobCreated` | core-device | perangkat (SSE) |
| `GoodsReceived`, `SupplierBillRecorded`, `SupplierPaid` | mod-procurement | mod-inventory, mod-accounting |
| `StockAdjusted`, `StockLow` | mod-inventory | mod-accounting, mod-procurement |
| `CustomerRegistered`, `PointsChanged` | mod-crm | — (notifikasi/SSE) |
| `BusinessDayClosed` | core-shift | core-report, core-catalog (reset stok habis), mod-accounting |
| `DailySummaryPublished` | core-report | mod-accounting |

## Sumber riset (dirujuk sebagai [Sn] di tiap BP)
- [S1] Bapenda DKI, *Buku Saku PBJT Makanan & Minuman* — tarif 10%, ambang Rp42 jt/bln, DPP, contoh diskon+SC: https://bapenda.jakarta.go.id/peraturan-perpajakan/unduh/buku-saku-pbjt-makanan-dan-minuman
- [S2] DDTC, PBJT makanan/minuman maks 10% (UU 1/2022): https://news.ddtc.co.id/berita/nasional/43965/djp-jelaskan-lagi-aturan-pajak-makanan-dan-minuman-di-uu-hkpd
- [S3] DJP, makan di restoran tidak kena PPN (Pasal 4A UU PPN): https://www.pajak.go.id/id/artikel/makan-di-restoran-tidak-kena-ppn
- [S4] majoo, pengaturan pajak (termasuk pajak, sebelum/sesudah diskon, per produk): https://majoo.id/panduan-pengguna/detail/325
- [S5] majoo, tutup kasir & rumus kas seharusnya: https://majoo.id/panduan-pengguna/detail/206 · https://majoo.id/panduan-pengguna/detail/261 · https://majoo.id/panduan-pengguna/detail/326
- [S6] majoo, void/refund/pembatalan dengan otorisasi PIN + alasan: https://majoo.id/panduan-pengguna/detail/153 · https://majoo.id/panduan-pengguna/detail/152
- [S7] majoo, Kitchen Display (status, timer peringatan/terlambat): https://majoo.id/panduan-pengguna/detail/259
- [S8] majoo, integrasi GrabFood (pemetaan menu, sinkron manual, batal): https://majoo.id/panduan-pengguna/detail/105
- [S9] majoo, inventori/resep/opname/HPP rata-rata: https://majoo.id/aplikasi-inventori · https://majoo.id/solusi/detail/purchase-order
- [S10] Mekari POS F&B split/merge bill: https://help-center.mekari.com/hc/en-us/articles/57479223602329 · majoo gabung meja: https://majoo.id/panduan-pengguna/detail/304
- [S11] Midtrans: status & webhook https://docs.midtrans.com/docs/transaction-status-cycle · https://docs.midtrans.com/docs/https-notification-webhooks · QRIS POS (expiry ≥15 mnt) https://docs.midtrans.com/docs/gopay-qris-pos-integration · refund https://docs.midtrans.com/reference/refund-transaction
- [S12] Bank Indonesia: MDR QRIS https://www.bi.go.id/id/publikasi/ruang-media/cerita-bi/Pages/mdr-QRIS.aspx · cek QRIS masuk https://www.bi.go.id/id/publikasi/ruang-media/cerita-bi/Pages/cara-memastikan-pembayaran-qris-benar-benar-masuk.aspx
- [S13] Selisih kas & kecurangan kasir: https://www.hashmicro.com/id/blog/laporan-tutup-kasir/ · https://accurate.id/aplikasi-kasir/meminimalisir-kecurangan-kasir/
- [S14] Loyalti kedai kopi (1 poin/Rp10.000): https://majoo.id/blog/detail/tips-membuat-program-loyalti-pelanggan-dengan-aplikasi-warung-kopi-1 · https://starbucks.co.id/frequently-asked-questions
- [S15] UU 27/2022 PDP (persetujuan tertulis/terekam): https://pasal.id/peraturan/uu/uu-no-27-tahun-2022
- [S16] Simpan dokumen pembukuan 10 tahun (UU KUP Ps. 28(11)): https://news.ddtc.co.id/berita/nasional/1805429/alasan-dokumen-dasar-pembukuan-wajib-disimpan-selama-10-tahun
- [S17] Tapping box pajak restoran di daerah: https://news.ddtc.co.id/berita/daerah/1805122/tingkatkan-pad-pemda-gencarkan-pemasangan-tapping-box-di-restoran
