# BP-09 End-of-Day Consolidation & Financial Reporting
**Tujuan:** setiap hari usaha outlet ditutup dengan angka final (omzet, PB1, SC, metode bayar, void/refund), dikonsolidasi ke
level brand, dan (Fase 3) dijurnal sampai laba rugi. **Aktor:** Manager outlet, Owner, Sistem (job), Akuntan.
**Pemicu:** manager menekan "Tutup Hari", atau job otomatis pada jam tutup hari outlet. **Fase:** 1 (akuntansi: 3).

```mermaid
flowchart LR
  S1{Cek: shift tertutup, tidak ada open bill / QRIS pending} -- lolos --> S2[Tutup hari usaha]
  S1 -- gagal --> W[Peringatan ke manager/owner]
  S2 --> S3[Rekap harian outlet] --> S4[Rekonsiliasi metode non-tunai]
  S3 --> S6[Dasbor brand lintas outlet] & S7[Rekap PBJT bulanan]
  S2 --> S8[Jurnal penjualan, HPP, biaya]:::opt --> S9[Laba rugi & tutup periode]:::opt
  L[Order offline terlambat] -.-> S5[Revisi rekap]
  classDef opt stroke-dasharray:4
```

| Langkah | Uraian | Modul pemilik |
|---|---|---|
| BP-09.S1 | Cek prasyarat: semua shift tertutup, tidak ada order belum lunas atau QRIS `pending`, perangkat tanpa antrean offline | core-shift, core-pos, core-device |
| BP-09.S2 | Tutup hari usaha → `BusinessDayClosed`; status habis katalog yang berlaku "sampai tutup hari" direset (BR-02-10) | core-shift, core-catalog |
| BP-09.S3 | Rekap harian: bruto, diskon, net, SC, PB1, pembulatan, void, refund, per metode, per kanal, per jam, per item | core-report |
| BP-09.S4 | Manager mencocokkan total QRIS/EDC/aggregator dengan mutasi/settlement; selisih diberi catatan | core-report |
| BP-09.S5 | Order offline tersinkron setelah hari ditutup → rekap hari itu direvisi (nomor revisi + audit) | core-report |
| BP-09.S6 | Owner melihat dasbor brand: per outlet, menu terlaris, tren | core-report |
| BP-09.S7 | Rekap PBJT bulanan per outlet (dasar pengenaan, PB1 terutang) untuk SPTPD | core-report |
| BP-09.S8 | Catat biaya operasional (sewa, listrik, gaji); jurnal otomatis: penjualan, PB1 terutang, SC, kas/QRIS, HPP, waste, kas keluar, hutang pemasok, biaya | mod-accounting |
| BP-09.S9 | Laporan laba rugi per outlet/brand; tutup periode bulanan | mod-accounting |
| BP-09.S10 | Tinjau audit log: void, refund, diskon manual, selisih kas, ubah harga/pajak/hak akses | core-report |

## Aturan bisnis
- **BR-09-1** Tanggal usaha ditentukan jam tutup hari outlet (`outlet.day_cutoff`): default 04:00 waktu lokal outlet (WIB/WITA/WIT),
  dapat diatur Owner per outlet, rentang 00:00–12:00, berlaku mulai hari usaha berikutnya. Dengan default, transaksi 00:00–03:59 masuk hari sebelumnya.
  Malam peralihan: hari usaha terakhir dengan jam lama berakhir pada jam tutup yang baru, jadi bisa lebih pendek atau lebih panjang dari
  24 jam; setiap waktu tetap punya tepat satu tanggal usaha, tanpa tanggal terlewat atau ganda (rincian CORE_IAM-009).
- **BR-09-2** Bila hari belum ditutup manual, job menutupnya setelah jeda sesudah jam tutup hari (default 60 menit, dapat diatur
  Owner per outlet, rentang 0–360 menit). Bila prasyarat gagal, hari ditandai
  `close_pending` dan owner diberi peringatan; job tidak menutup shift atau membatalkan order secara paksa.
- **BR-09-3** Pendapatan diakui saat order lunas; order belum lunas bukan omzet. Void dan refund ditampilkan terpisah dari omzet.
- **BR-09-4** Definisi: Bruto = Σ baris sebelum diskon; Net = Bruto − diskon; Total ditagih = Net + SC + PB1 (exclude) atau
  Net + SC + PB1 atas SC (include); PB1 terutang = PB1 order lunas − PB1 refund.
- **BR-09-5** Rekap yang sudah ditutup tidak diubah diam-diam: setiap perubahan membuat revisi baru dengan alasan.
- **BR-09-6** Laporan brand hanya menjumlahkan outlet yang boleh diakses pengguna (RBAC); data antar brand tidak pernah digabung.
- **BR-09-7** Data transaksi, jurnal, dan audit log disimpan minimal 10 tahun [S16] (aturan sistem, kewajiban hukum).
- **BR-09-8** Jurnal append-only dan seimbang (debit = kredit); koreksi lewat jurnal balik. Periode tertutup menolak jurnal baru;
  event terlambat dijurnal ke periode terbuka berikutnya dengan referensi tanggal asli.
- **BR-09-9** HPP harian = Σ nilai konsumsi bahan (biaya rata-rata) dari BP-06; hanya bila MOD_INVENTORY aktif.

## Pengecualian
- Manager lupa menutup shift → hari `close_pending`; manager menutup paksa shift (BP-03) lalu menutup hari.
- Settlement QRIS kurang dari total sistem → catatan rekonsiliasi, tindak lanjut ke provider/bank.
- Pemda mewajibkan tapping box/e-tax [S17] → di luar sistem; rekap PBJT dipakai sebagai pembanding.

## Domain event
Memancarkan `BusinessDayClosed`, `DailySummaryPublished`. Mendengar semua event penjualan, shift, stok, pembelian (Fase 3: jurnal).

## Modul opsional nonaktif
MOD_ACCOUNTING nonaktif → S8–S9 tidak ada; laporan dari core saja. MOD_INVENTORY nonaktif → HPP dan margin tidak ditampilkan.
MOD_DELIVERY nonaktif → kanal aggregator hanya dari input manual.

## Android vs iPad
Laporan dibaca di keduanya; laporan tutup hari dicetak lewat jalur cetak biasa (Android langsung, iPad AirPrint/Print Station).
