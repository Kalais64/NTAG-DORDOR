# BP-03 Shift & Cash Control Cycle
**Tujuan:** setiap rupiah tunai di laci bisa dipertanggungjawabkan: selisih kas dihitung per shift, setiap transaksi tercatat
per kasir; selisih terdeteksi dini.
**Aktor:** Kasir, Supervisor/Manager, Owner. **Pemicu:** kasir mulai/selesai bertugas, ada pengeluaran kecil dari laci,
pergantian shift. **Fase:** 1.

```mermaid
sequenceDiagram
  actor K as Kasir
  participant P as POS (perangkat)
  participant S as core-shift
  actor M as Manager
  K->>P: Login PIN (BP-03.S1)
  K->>S: Buka shift + kas awal (S2)
  Note over P,S: Penjualan BP-04 tercatat ke shift (S3)
  K->>S: Kas masuk/keluar + alasan (S4)
  K->>S: Tutup shift: hitung buta per pecahan (S6)
  S-->>K: Kas seharusnya, selisih, laporan dicetak (S7)
  S->>M: Selisih > toleransi → minta persetujuan PIN (S8)
```

| Langkah | Uraian | Modul pemilik |
|---|---|---|
| BP-03.S1 | Kasir login PIN di perangkat POS yang terpasang ke outlet | core-iam, core-device |
| BP-03.S2 | Buka shift di perangkat: input kas awal; server membuat/memakai hari usaha (BR-03-11) | core-shift |
| BP-03.S3 | Pembayaran BP-04 dan refund tunai dicatat ke shift aktif perangkat: core-pos mengisi `shift_id` dari facade `CoreShift.currentShift` | core-pos → core-shift |
| BP-03.S4 | Kas masuk / kas keluar (beli es batu, galon) / setor ke brankas, dengan kategori & alasan | core-shift |
| BP-03.S5 | Buka laci tanpa transaksi ("no sale") dicatat | core-shift, audit |
| BP-03.S6 | Tutup shift: kasir menghitung kas fisik (per pecahan atau total) tanpa melihat angka sistem | core-shift |
| BP-03.S7 | Sistem menghitung kas seharusnya & selisih, rekap per metode bayar, mencetak laporan shift. Rekap penjualan/refund diambil lewat port `ShiftTenderPort` milik core-shift yang diimplementasikan core-pos (DI), bukan dengan membaca tabel `pos.*` | core-shift (+core-pos via port), core-device |
| BP-03.S8 | Selisih melebihi toleransi → alasan + persetujuan supervisor; manager bisa menutup paksa shift perangkat rusak | core-shift, audit |

## Aturan bisnis
- **BR-03-1** Satu shift terbuka per perangkat POS (satu laci). Beberapa kasir boleh bergantian login dalam satu shift; setiap
  transaksi mencatat kasir yang memprosesnya.
- **BR-03-2** Pembayaran apa pun dan refund tunai hanya bisa diproses bila perangkat punya shift terbuka. Mencatat/menyimpan order
  tanpa pembayaran (pelayan, open bill) tidak butuh shift.
- **BR-03-3** Kas awal terisi otomatis dari setelan shift (default Rp0, dapat diatur Owner/Manager per outlet, rentang ≥Rp0) dan
  boleh diubah kasir; nilainya tercatat [S5].
- **BR-03-4** Kas seharusnya = kas awal + penjualan tunai (setelah kembalian & pembulatan) + kas masuk − kas keluar − setoran
  brankas − refund tunai [S5]. QRIS, EDC, dan aggregator tidak masuk laci; dilaporkan per metode untuk dicocokkan dengan mutasi.
- **BR-03-5** Hitung buta (default aktif, dapat diatur Owner per outlet): angka kas seharusnya baru tampil setelah hitungan dikirim.
  Hitungan tidak bisa diubah setelah dikirim (aturan sistem).
- **BR-03-6** Setiap selisih ≠ 0 wajib diberi alasan. Selisih melebihi toleransi (default Rp10.000, dapat diatur Owner per outlet,
  rentang ≥Rp0; Rp0 = setiap selisih butuh persetujuan) wajib disetujui pemegang izin `shift.variance.approve` (default Manager/Owner)
  dengan PIN. Pola selisih berulang per kasir ditampilkan di laporan [S13].
- **BR-03-7** Kas keluar wajib kategori + keterangan; kas keluar di atas batas (default Rp100.000, dapat diatur Owner per outlet,
  rentang ≥Rp0) butuh persetujuan pemegang izin `shift.cash_out.approve` (default Manager/Owner).
- **BR-03-8** Tutup shift ditolak bila perangkat offline, ada pembayaran QRIS dinamis `pending` di perangkat itu, atau antrean
  order offline perangkat belum tersinkron. Order belum lunas (open bill) tidak menghalangi; pembayarannya masuk shift saat dilunasi.
- **BR-03-9** Shift yang sudah ditutup tidak bisa dibuka ulang; koreksi hanya lewat catatan penyesuaian manager (audit).
- **BR-03-10** Hari usaha tidak bisa ditutup (BP-09) selama masih ada shift terbuka di outlet.
- **BR-03-11** Buka shift offline hanya boleh bila status terakhir dari server untuk perangkat itu = tidak ada shift terbuka. Kas awal
  ditandai `opened_offline`. Bila saat sinkron ternyata tumpang tindih dengan shift lain di perangkat itu, shift tetap diterima
  dengan flag `shift_overlap`. Hari usaha tidak pernah dibuat perangkat; server membuat/memakai hari usaha dari waktu buka + jam tutup hari.
- **BR-03-12** Login PIN saat offline hanya untuk staf yang pernah login online di perangkat itu dalam jendela offline (default 24 jam,
  rentang 1–72, setelan platform yang diatur admin Seduhin); percobaan salah dikunci secara lokal dengan aturan yang sama (BR-01-9).
- **BR-03-13** Arah dependensi (aturan sistem): core-pos → core-shift (`CoreShift.currentShift`). core-shift tidak mengimpor core-pos;
  rekap tender per shift (penjualan tunai setelah kembalian & pembulatan, refund tunai, total per metode bayar) diminta lewat
  `ShiftTenderPort` yang didefinisikan core-shift dan diimplementasikan core-pos lewat DI, dalam transaksi tutup shift yang sama.

## Pengecualian
- Perangkat rusak/hilang saat shift terbuka → manager menutup paksa dari perangkat lain dengan hitungan fisik manager.
- Kasir lupa menutup shift melewati jam tutup hari → hari usaha tertahan dan owner diberi peringatan (BP-09).
- Laci tidak terbuka otomatis (printer mati) → transaksi tetap tercatat; laci dibuka dengan kunci dan dicatat sebagai "no sale".

## Domain event
`ShiftOpened`, `CashMovementRecorded`, `ShiftClosed` (memuat kas seharusnya, hitungan, selisih).

## Modul opsional nonaktif
MOD_ACCOUNTING nonaktif → kas keluar dan selisih hanya tercatat di shift/laporan, tidak dijurnal.

## Android vs iPad
Android: laci dibuka lewat perintah ESC/POS ke printer kasir (Bluetooth/USB). iPad: laci dibuka lewat Print Station bila laci
tersambung ke printer di sana, atau dengan kunci manual. Di kedua perangkat shift boleh dibuka saat offline (BR-03-11, ID UUIDv7,
disinkron idempoten), tetapi tidak bisa ditutup saat offline.
