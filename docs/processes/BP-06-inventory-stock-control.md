# BP-06 Inventory Consumption & Stock Control
**Tujuan:** stok bahan per outlet tercatat otomatis dari penjualan dan pergerakan fisik, sehingga HPP, susut, dan kebutuhan
belanja terlihat. **Aktor:** Sistem, Manager outlet, Staf (barista/gudang), Owner. **Pemicu:** `OrderPaid`, `OrderRefunded`,
GRN diposting (facade `Inventory.receiveStock` dari BP-07), jadwal opname, bahan rusak, kiriman antar outlet. **Fase:** 2 (MOD_INVENTORY).

```mermaid
flowchart LR
  OP[OrderPaid] --> S1[Konsumsi resep]
  RF[OrderRefunded + kembalikan stok] --> S2[Balik konsumsi]
  GR[Inventory.receiveStock dari GRN / terima langsung] --> S3[Stok masuk + biaya rata-rata]
  S4[Produksi bahan setengah jadi] & S5[Waste] & S6[Transfer antar outlet] & S7[Stock opname] --> L[(Ledger stok)]
  S1 & S2 & S3 --> L --> S8[Saldo & peringatan stok minimum]
```

| Langkah | Uraian | Modul pemilik |
|---|---|---|
| BP-06.S1 | Handler `OrderPaid`: pecah resep varian + opsi modifier → gerakan `sale` per bahan | mod-inventory |
| BP-06.S2 | Handler `OrderRefunded` bertanda "kembalikan stok" → gerakan balik | mod-inventory |
| BP-06.S3 | Stok masuk: facade `Inventory.receiveStock(tx)` yang dipanggil mod-procurement saat GRN/retur diposting (BP-07.S5, S8; satu transaksi dengan GRN), atau penerimaan langsung tanpa PO (→ `StockReceived` `source=direct`; bayar tunai dari laci lewat facade core-shift); hitung ulang biaya rata-rata | mod-inventory (+core-shift via facade) |
| BP-06.S4 | Produksi bahan setengah jadi (sirup gula aren, cold brew): bahan keluar, bahan jadi masuk | mod-inventory |
| BP-06.S5 | Catat waste (kedaluwarsa, rusak, tumpah, salah buat) bahan atau produk | mod-inventory |
| BP-06.S6 | Transfer antar outlet: kirim → terima (jumlah aktual) | mod-inventory |
| BP-06.S7 | Stock opname: hitung fisik, selisih, persetujuan manager → gerakan penyesuaian | mod-inventory |
| BP-06.S8 | Saldo per bahan per outlet; saldo ≤ minimum → `StockLow` | mod-inventory |

## Aturan bisnis
- **BR-06-1** Master bahan, satuan, dan resep di level tenant; saldo dan gerakan stok di level outlet.
- **BR-06-2** Setiap bahan punya satuan dasar (g, ml, pcs) dan konversi satuan beli (1 kg = 1.000 g; 1 karton = 12 L) [S9].
- **BR-06-3** Penjualan tidak pernah diblokir oleh stok (aturan sistem: POS offline tidak bisa mengecek saldo); saldo boleh negatif dan
  ditandai di laporan. Menghentikan penjualan dilakukan lewat status "habis" (BR-02-10).
- **BR-06-4** Ledger gerakan stok append-only; saldo = jumlah gerakan. Koreksi hanya lewat gerakan penyesuaian.
- **BR-06-5** Biaya rata-rata bergerak per bahan per outlet (aturan sistem, satu metode untuk semua kafe): saat stok masuk, biaya baru = (qty lama × biaya lama + qty masuk ×
  biaya masuk) ÷ (qty lama + qty masuk); bila qty lama ≤0, biaya baru = biaya masuk. Biaya per satuan dasar disimpan dengan 4 desimal; nilai gerakan (qty × biaya)
  dibulatkan ke rupiah utuh. Konsumsi dan waste dinilai dengan biaya saat itu [S9].
- **BR-06-6** Void sebelum lunas tidak memotong stok. Refund: pilihan per refund, default tidak mengembalikan stok (sudah dibuat);
  manager mencentang "kembalikan stok" hanya untuk item yang belum dibuat.
- **BR-06-7** Waste wajib kategori alasan; waste produk jadi memotong bahan sesuai resep.
- **BR-06-8** Transfer: stok keluar dari pengirim saat dikirim, masuk ke penerima sejumlah yang diterima, dengan biaya pengirim.
  Kekurangan dicatat sebagai waste "susut kirim" di outlet pengirim.
- **BR-06-9** Opname: sistem mencatat saldo saat hitung dimulai; penjualan selama hitung tetap dihitung. Hasil berlaku setelah disetujui
  manager; nilai selisih (qty × biaya) dilaporkan [S9].
- **BR-06-10** Saat MOD_INVENTORY pertama aktif, saldo awal diisi lewat opname pertama; penjualan sebelumnya tidak diproses.
- **BR-06-11** `StockLow` dipancarkan saat saldo turun ke/di bawah stok minimum bahan (`stock_balance.min_qty`): default kosong = tanpa
  peringatan, dapat diatur Manager per outlet per bahan, rentang ≥0 (satuan dasar).
- **BR-06-12** Stok masuk dari GRN dicatat atomik (aturan sistem): mod-procurement memanggil `Inventory.receiveStock(tx)` di dalam transaksi
  posting GRN, sehingga GRN `posted` selalu punya gerakan `receipt`/`return` dan sebaliknya. Gagal di stok = GRN batal diposting.
- **BR-06-13** Penerimaan langsung tanpa PO (aturan sistem) memancarkan `StockReceived.v1` (`source=direct`, tanpa `goods_receipt_id`;
  bahan, qty, nilai Rupiah, cara bayar) untuk jurnal mod-accounting lewat tepi ACC→INV. Penerimaan lewat `receiveStock(tx)` dari
  procurement **tidak** memancarkannya (sudah dijurnal dari `GoodsReceived`), sehingga tidak ada jurnal ganda. Bayar tunai dari laci
  dicatat sebagai kas keluar shift lewat facade core-shift dalam transaksi yang sama (BR-03-7 berlaku).

## Pengecualian
- Resep belum ada → tidak ada konsumsi; produk masuk daftar "produk tanpa resep".
- Order offline yang tersinkron terlambat → konsumsi dicatat dengan tanggal usaha order, bukan tanggal sinkron.
- Opname dibatalkan → tidak ada gerakan.
- Penerima transfer menolak barang rusak → jumlah diterima 0, selisih sebagai waste pengirim.

## Domain event
Mendengar `OrderPaid`, `OrderRefunded`. Menyediakan facade `Inventory.receiveStock(tx)` untuk mod-procurement (tepi keras PRC→INV).
Memancarkan `StockAdjusted` (waste/opname/transfer) dan `StockReceived` (hanya penerimaan langsung) untuk jurnal mod-accounting,
serta `StockLow` (untuk saran mod-procurement).

## Modul opsional nonaktif
MOD_INVENTORY nonaktif → event penjualan diabaikan, menu stok tersembunyi. MOD_PROCUREMENT nonaktif → stok masuk lewat penerimaan
langsung (S3). MOD_ACCOUNTING nonaktif → `StockAdjusted`/`StockReceived` tidak dijurnal.

## Android vs iPad
Sama. Opname dilakukan di tablet; hitungan disimpan bertahap di server, tidak tersedia offline.
