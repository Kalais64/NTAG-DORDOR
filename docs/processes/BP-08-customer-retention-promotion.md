# BP-08 Customer Retention & Promotion
**Tujuan:** pelanggan dikenali lintas outlet satu brand, mendapat poin/tier/reward, dan promo berjalan otomatis dengan batas
yang jelas. **Aktor:** Pelanggan, Kasir, Owner/marketing, Sistem (job terjadwal). **Pemicu:** pelanggan mendaftar atau
menyebut nomor HP, order lunas/refund, owner membuat promo, jadwal kedaluwarsa poin. **Fase:** 2 (MOD_CRM).

```mermaid
sequenceDiagram
  actor C as Pelanggan
  participant U as UI POS
  participant R as mod-crm
  participant P as core-pos
  C->>U: Sebut nomor HP / daftar (S1, S2)
  U->>R: Endpoint crm: cari/daftar pelanggan
  R->>P: facade CorePos.attachCustomer(order, customer_id)
  U->>R: Endpoint crm: terapkan promo/voucher/tukar poin (S3)
  R->>R: Validasi + catat promotion_redemption (applied)
  R->>P: facade CorePos.applyDiscount(source, source_id)
  P-->>R: OrderPaid (outbox)
  R->>R: Tambah poin, catat pemakaian promo, evaluasi tier (S4)
  P-->>R: OrderRefunded / OrderVoided → balik poin & promo (S5)
  R->>R: Job: poin kedaluwarsa, evaluasi tier (S6, S7)
```

| Langkah | Uraian | Modul pemilik |
|---|---|---|
| BP-08.S1 | Daftar pelanggan (POS atau QR): nomor HP, nama, persetujuan data & persetujuan promosi | mod-crm |
| BP-08.S2 | Kaitkan pelanggan ke order: endpoint mod-crm mencari nomor HP lalu memanggil facade `CorePos.attachCustomer` | mod-crm → core-pos |
| BP-08.S3 | Terapkan promo otomatis, voucher, atau tukar poin: mod-crm memvalidasi, mencatat `promotion_redemption`/ledger, lalu memanggil facade `CorePos.applyDiscount` | mod-crm → core-pos |
| BP-08.S4 | Handler `OrderPaid`: poin bertambah, pemakaian promo final, tier dievaluasi | mod-crm |
| BP-08.S5 | Handler refund/void: poin & pemakaian promo dibalik | mod-crm |
| BP-08.S6 | Job harian: poin kedaluwarsa | mod-crm |
| BP-08.S7 | Owner mengelola program poin, tier, reward, promo, voucher | mod-crm |
| BP-08.S8 | Pelanggan meminta lihat/hapus data → data dianonimkan, riwayat transaksi tetap | mod-crm |

## Aturan bisnis
- **BR-08-1** Pelanggan di level tenant, berlaku di semua outlet brand. Nomor HP unik per tenant (format +62).
- **BR-08-2** Data pelanggan hanya disimpan setelah persetujuan tercatat (waktu, saluran, petugas); persetujuan promosi terpisah [S15].
- **BR-08-3** Poin dihitung dari nilai net setelah diskon, tanpa PB1, SC, dan bagian yang dibayar dengan poin. Rasio default 1 poin
  per Rp10.000, dapat diatur Owner per tenant (`loyalty_program`), rentang Rp1.000–Rp1.000.000 per poin; dibulatkan ke bawah [S14].
  Poin dicatat saat order lunas, tidak untuk order belum lunas.
- **BR-08-4** Poin kedaluwarsa default 12 bulan sejak diperoleh, dapat diatur Owner per tenant, rentang 1–36 bulan atau tanpa
  kedaluwarsa; penukaran memakai poin tertua dulu.
- **BR-08-5** Ledger poin append-only (earn, redeem, expire, reverse, adjust); saldo = jumlah ledger; penyesuaian manual butuh izin
  `crm.points.adjust` (default Owner/Manager) + audit.
- **BR-08-6** Tier dievaluasi dari total belanja (default) atau poin dalam jendela default 12 bulan (rentang 3–24); dasar dan jendela
  dapat diatur Owner per tenant. Naik segera; turun hanya saat evaluasi ulang di akhir jendela sejak tier diperoleh [S14].
- **BR-08-7** Satu order maksimal satu promo (otomatis atau voucher) ditambah penukaran poin (aturan sistem, mencegah tumpukan
  diskon yang sulit diaudit); sistem memilih promo otomatis yang
  paling menguntungkan pelanggan. Diskon promo mengurangi dasar SC & PB1 (BR-04-3).
- **BR-08-8** Promo punya periode, hari & jam (happy hour), outlet, kanal, syarat minimum, kuota total dan per pelanggan.
  Status: `draft → active ⇄ paused → ended`.
- **BR-08-9** Voucher bernilai unik per kode; status `issued → redeemed | expired | cancelled`; sekali pakai kecuali ditandai multi-pakai.
- **BR-08-10** Refund penuh membalik semua poin & pemakaian promo; refund sebagian membalik poin proporsional; promo tidak dikembalikan.
- **BR-08-11** Penukaran poin butuh izin `crm.redeem` (default Owner, Manager, Kasir; dapat diatur Owner per peran lewat
  `role_permission`) dan tercatat di audit.

## Pengecualian
- Nomor HP sudah terdaftar → tampilkan pelanggan yang ada, tidak membuat duplikat.
- Order offline → pelanggan tidak bisa dikaitkan saat offline; kasir bisa mengaitkan setelah sinkron, sebelum hari usaha ditutup.
- Kuota promo dicadangkan saat diterapkan (`applied`); bila kuota sudah habis, mod-crm menolak penerapan. Order di-void → `OrderVoided`
  melepas cadangan kuota dan poin yang ditukar.

## Domain event
Mendengar `OrderPaid`, `OrderRefunded`, `OrderVoided`. Memancarkan `CustomerRegistered`, `PointsChanged`.

## Modul opsional nonaktif
MOD_CRM nonaktif → POS tanpa kolom pelanggan, promo, dan poin; diskon manual tetap. Poin tidak dihitung mundur saat diaktifkan.

## Android vs iPad
Sama. Pendaftaran mandiri lewat `apps/order` (QR) di ponsel pelanggan.
