# BP-07 Procure-to-Pay
**Tujuan:** pembelian bahan dari pemasok terkendali dari permintaan sampai pembayaran, harga beli terekam, dan stok masuk
otomatis. **Aktor:** Manager outlet/staf (peminta), Owner (penyetuju), Pemasok, Owner/keuangan (pembayar).
**Pemicu:** stok di bawah minimum, jadwal belanja rutin, kebutuhan mendadak. **Fase:** 2 (MOD_PROCUREMENT).

```mermaid
flowchart LR
  S1[Master pemasok & item] --> S2[Permintaan pembelian]
  SL[StockLow] -.saran.-> S2
  S2 --> S3{Disetujui?} -- ya --> S4[Terbitkan PO] --> S5[Terima barang GRN]
  S3 -- tidak --> X[Ditolak]
  S5 --> GR[Inventory.receiveStock tx → stok, satu transaksi]
  S5 --> S6[Catat tagihan pemasok] --> S7[Bayar pemasok]
  S8[Belanja langsung tanpa PO] --> S5
```

| Langkah | Uraian | Modul pemilik |
|---|---|---|
| BP-07.S1 | Kelola pemasok dan item pemasok (bahan, satuan beli, harga terakhir, termin) | mod-procurement |
| BP-07.S2 | Outlet membuat permintaan pembelian (saran dari stok minimum) | mod-procurement |
| BP-07.S3 | Owner menyetujui/menolak permintaan | mod-procurement |
| BP-07.S4 | Terbitkan PO ke pemasok (PDF/WhatsApp), status `issued` | mod-procurement |
| BP-07.S5 | Terima barang (GRN): qty & harga aktual, tolak barang rusak, penerimaan sebagian; posting GRN + facade `Inventory.receiveStock(tx)` dalam satu transaksi → `GoodsReceived` | mod-procurement (+mod-inventory via facade) |
| BP-07.S6 | Catat tagihan/nota pemasok, cocokkan dengan PO & GRN | mod-procurement |
| BP-07.S7 | Bayar pemasok (tunai dari laci, tunai dari brankas, transfer) → `SupplierPaid` | mod-procurement (+core-shift) |
| BP-07.S8 | Belanja langsung (pasar/minimarket) tanpa PO: GRN dengan foto nota, stok masuk lewat `Inventory.receiveStock(tx)` seperti S5 | mod-procurement (+mod-inventory via facade) |

## Aturan bisnis
- **BR-07-1** Pemasok & item pemasok di level tenant; permintaan, PO, GRN, tagihan di level outlet tujuan.
- **BR-07-2** Status PO: `draft → issued → partially_received → received → closed`; `cancelled` hanya sebelum ada GRN.
- **BR-07-3** Satu PO boleh diterima bertahap. Penerimaan melebihi qty PO butuh persetujuan pemegang izin
  `procurement.receipt.over_approve` (default Manager/Owner).
- **BR-07-4** Harga GRN berbeda dari harga PO ditandai; harga GRN menjadi harga terakhir item pemasok dan masuk biaya rata-rata (BR-06-5).
- **BR-07-5** GRN yang sudah diposting tidak bisa diubah; koreksi lewat retur ke pemasok (GRN negatif dengan alasan).
  Posting GRN/retur dan gerakan stoknya atomik: satu transaksi lewat facade `Inventory.receiveStock(tx)` (BR-06-12), bukan event.
- **BR-07-6** PPN pada pembelian menjadi bagian biaya bahan, karena penjualan makanan/minuman kafe objek PBJT dan bukan objek PPN [S3].
- **BR-07-7** Tagihan pemasok: `unpaid → partially_paid → paid`; jatuh tempo = tanggal tagihan + termin pemasok
  (`supplier.payment_term_days`: default 0 hari = tunai, dapat diatur Owner/Manager per pemasok (tenant), rentang 0–180 hari).
- **BR-07-8** Pembayaran tunai dari laci dicatat juga sebagai kas keluar shift (BP-03.S4).
- **BR-07-9** Penyetuju permintaan/PO tidak boleh orang yang sama dengan peminta, kecuali Owner (aturan sistem: pemisahan tugas;
  siapa yang boleh menyetujui diatur lewat izin peran).

## Pengecualian
- Pemasok kirim sebagian → PO `partially_received`; sisa bisa ditutup manual dengan alasan.
- Barang rusak saat diterima → qty ditolak tidak masuk stok; dicatat di GRN.
- Tagihan tidak cocok dengan GRN (qty/harga) → tagihan ditandai, pembayaran butuh persetujuan Owner.

## Domain event
`GoodsReceived`, `SupplierBillRecorded`, `SupplierPaid` (ke mod-accounting lewat tepi lunak ACC⇢PRC; diabaikan bila ACCOUNTING nonaktif).
Stok tidak diperbarui lewat event, tetapi lewat facade `Inventory.receiveStock(tx)` (tepi keras PRC→INV). Mendengar `StockLow` untuk saran permintaan.

## Modul opsional nonaktif
MOD_PROCUREMENT tidak bisa aktif tanpa MOD_INVENTORY. Bila nonaktif, stok masuk lewat penerimaan langsung di BP-06.S3 dan
hutang pemasok tidak dilacak. MOD_ACCOUNTING nonaktif → tidak ada jurnal hutang. MOD_ACCOUNTING boleh aktif tanpa MOD_PROCUREMENT
(tepi lunak): tanpa event pemasok, jurnal hutang tidak terbentuk.

## Android vs iPad
Sama. GRN di tablet dengan foto nota (kamera perangkat); PDF PO dibagikan lewat menu share perangkat.
