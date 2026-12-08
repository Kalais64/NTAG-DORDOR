# BP-04 Order-to-Cash Multi-Channel
**Tujuan:** setiap pesanan dari kasir, meja, QR, atau aggregator tercatat, dihitung benar (diskon, SC, PB1), dibayar, diteruskan
ke produksi, dan diserahkan. **Aktor:** Kasir, Pelayan, Pelanggan, Supervisor, Midtrans, Aggregator. **Pemicu:** pelanggan memesan.
**Fase:** 1 (QRIS dinamis setelah integrasi Midtrans; aggregator: 3).

```mermaid
flowchart LR
  S1[Buat order: kanal, tipe layanan] --> S2{Bayar dulu?}
  S2 -- open bill / QR / meja --> S3[Kirim ke produksi OrderSubmitted] --> S4
  S2 -- kasir counter --> S4[Diskon/promo + hitung total] --> S5[Bayar: tunai/QRIS/EDC/split]
  S5 --> S6[Lunas OrderPaid + struk] --> S11[Siap / diserahkan OrderReady, OrderServed]
  S1 -.-> S7[Pisah/gabung bill]:::opt
  S1 -.-> S8[Void sebelum lunas]
  S6 -.-> S9[Refund sesudah lunas]
  X[Antrean offline] -.sinkron.-> S10[Terima order offline]
  classDef opt stroke-dasharray:4
```

| Langkah | Uraian | Modul pemilik |
|---|---|---|
| BP-04.S1 | Buat order: kanal (kasir, meja, QR, aggregator), tipe layanan (dine-in/take away/delivery), item+modifier. Meja/QR dan aggregator: modul opsional memanggil facade `CorePos.createOrder` | core-pos (via facade dari mod-table-qr, mod-delivery) |
| BP-04.S2 | Pesanan QR/aggregator diterima staf (atau lunas online) sebelum diproduksi | core-pos |
| BP-04.S3 | Kirim item ke produksi → `OrderSubmitted` (open bill: saat disimpan; counter: saat lunas) | core-pos |
| BP-04.S4 | Diskon manual di POS; promo/voucher/tukar poin lewat endpoint mod-crm → facade `CorePos.applyDiscount(source, source_id)`; hitung subtotal, SC, PB1, pembulatan | core-pos (+mod-crm via facade) |
| BP-04.S5 | Terima pembayaran: tunai (uang diterima, kembalian), QRIS statis/EDC (konfirmasi kasir), QRIS dinamis (Midtrans), split | core-pos |
| BP-04.S6 | Order lunas → `OrderPaid`; struk dicetak (online: `print_job` server; offline: cetak lokal, BR-04-15) atau ditampilkan | core-pos, core-device |
| BP-04.S7 | Pisah bill (pindah item ke order baru) / gabung bill / pindah meja | core-pos, mod-table-qr |
| BP-04.S8 | Void item/order sebelum lunas (alasan + izin) → `OrderLineVoided` / `OrderVoided` | core-pos |
| BP-04.S9 | Refund penuh/sebagian sesudah lunas (alasan + izin, online) → `OrderRefunded` | core-pos |
| BP-04.S10 | Sinkron order tunai offline dengan Idempotency-Key, beserta catatan cetak lokalnya (`print_job` `offline_local`) | core-pos, core-device |
| BP-04.S11 | Tandai item siap/diserahkan: dari mod-kds via facade `CorePos.markLinesReady/Served`, atau tombol "Siap" kasir per order bila KDS nonaktif atau stasiunnya mode `ticket` → `OrderReady` (tiket stasiun `ticket` ikut `ready`, BR-05-5), `OrderServed` | core-pos |

## Aturan bisnis
- **BR-04-1** Order milik outlet, mencatat kanal, tipe layanan, dan tanggal usaha; order kanal POS wajib mencatat perangkat dan kasir
  (kanal lain, mis. pesanan QR atau aggregator, boleh tanpa keduanya). Pembayaran yang diterima kasir di POS mencatat shift aktif perangkat dan penerimanya;
  pembayaran yang lunas tanpa kasir (QRIS dinamis pesanan QR bayar online) tanpa shift dan masuk rekap hari usaha.
- **BR-04-2** Order menyimpan salinan nama/harga item dan setelan pajak outlet saat order dibuat (BR-01-8, BR-02-4).
- **BR-04-3** Hitung per nota: baris = (harga varian + Σ opsi) × qty; diskon item, lalu diskon order dialokasikan pro-rata ke baris.
  B = bruto, B_kena = bruto baris kena PB1, G = net setelah diskon, G_kena = net baris kena PB1. Diskon selalu mengurangi DPP PB1.
  Dasar SC = setelan `sc_base` outlet (default setelah diskon, atau sebelum diskon; BR-01-7), selalu **tanpa porsi PB1**. Rumus = aturan sistem.
  - f = 1 + t (include) atau 1 (exclude). D_kena = (sebelum diskon ? B_kena : G_kena) ÷ f; D_bebas = sebelum diskon ? B − B_kena : G − G_kena;
    D = D_kena + D_bebas. SC = r(D × sc), dan SC = 0 bila G = 0. SC_kena = SC × D_kena ÷ D bila D > 0, selain itu 0.
  - **Exclude:** PB1 = r((G_kena + k·SC_kena) × t); Total = G + SC + PB1.
  - **Include:** PB1_menu = G_kena − r(G_kena ÷ f); PB1_sc = r(k·SC_kena × t); PB1 = PB1_menu + PB1_sc; Total = G + SC + PB1_sc.
  - t = tarif PB1, sc = tarif SC, k = 1 bila SC kena PB1. Semua nilai antara = pecahan bilangan bulat; r() = pembulatan ke rupiah
    terdekat (setengah ke atas), hanya di tempat yang tertulis, sekali per nota.
  - Dasar: DPP PBJT = jumlah yang dibayar konsumen, termasuk SC ([Hukumonline](https://www.hukumonline.com/klinik/a/cara-menghitung-biaya-pajak-restoran-lt5faba191bbdee/),
    [S1]); bagian SC mengikuti status pajak baris asalnya ([Square](https://squareup.com/help/gb/en/article/7625-get-started-with-service-charges),
    [Square API](https://developer.squareup.com/docs/orders-api/service-charges)); pada harga include, PB1 dikeluarkan dulu dari dasar SC
    ([Eats365](https://support.eats365pos.com/service-charge/set-up-service-charge)).
- **BR-04-4** Pembulatan tunai: default nonaktif, dapat diatur Owner per outlet (nonaktif/ke bawah, kelipatan 100/500/1.000, default 100).
  Hanya untuk pembayaran tunai, dicatat terpisah, dan tidak mengubah PB1/SC. Lihat BR-04-16 untuk total di bawah kelipatan.
- **BR-04-5** Batas diskon manual per peran (`role.manual_discount_limit_bp`): default Owner & Manager 100%, peran lain 0%; dapat diatur
  Owner per peran (tenant), rentang 0–100%. Di atas batas butuh PIN pemegang izin `pos.discount.override` (default Manager/Owner)
  + alasan. Komplimen = diskon 100% + alasan.
  Diskon dari promo/voucher/poin hanya masuk lewat facade dan mencatat sumbernya.
- **BR-04-6** Split tender: pembayaran ditambah sampai lunas; hanya tunai yang boleh melebihi sisa tagihan (kembalian).
- **BR-04-7** QRIS statis/EDC: kasir konfirmasi setelah melihat notifikasi/mutasi di aplikasi merchant, bukan tangkapan layar pelanggan [S12]. Isian nomor
  referensi/4 digit akhir default wajib, dapat diatur Owner per metode bayar per outlet.
- **BR-04-8** QRIS dinamis: kedaluwarsa default 15 menit, dapat diatur Owner per outlet, rentang 15–60 menit [S11]; lunas hanya dari webhook terverifikasi atau Status API; status `settlement`
  menang atas `pending` yang datang belakangan; webhook diproses idempoten.
- **BR-04-9** Void = sebelum lunas; refund = sesudah lunas. Keduanya butuh izin, alasan, tercatat di audit, dan tidak bisa offline [S6].
  Baris keranjang yang belum di-submit dan belum disimpan sebagai open bill belum tercatat: boleh diubah qty/dihapus bebas tanpa izin.
  Order offline yang sudah masuk antrean dan baris yang sudah dikirim ke produksi (`order_line.submitted_at` terisi) sudah tercatat:
  pembatalannya wajib lewat void.
  Refund QRIS dinamis lewat API provider bila didukung; selain itu refund tunai dari laci (masuk shift) atau transfer manual.
- **BR-04-10** Endpoint buat/bayar order idempoten: kunci UUIDv7 yang sama mengembalikan respons tersimpan, bukan order baru.
- **BR-04-11** Offline: hanya order + tunai. Server tidak menolak order lunas dari antrean; beri flag `price_mismatch`,
  `shift_closed`, `shift_overlap`, `device_revoked`, `late_sync`, `unverified_actor` (login PIN online kasir di perangkat itu tidak
  tercatat dalam jendela offline) atau `staff_inactive` (kasir nonaktif/tanpa izin saat sinkron). Harga resmi dihitung ulang server dari
  riwayat snapshot versi yang dirujuk; total klien hanya untuk mendeteksi selisih dan disimpan di samping nilai server (ADR-003 #6).
- **BR-04-12** Nomor nota `OUTLET-PERANGKAT-urut`, unik per outlet. Server menyimpan urutan terakhir perangkat dan mengirimnya saat
  login; bila tetap bentrok saat sinkron, server menambah sufiks dan flag `receipt_no_conflict`, tidak menolak order.
  Struk memuat subtotal, diskon, SC, PB1 terpisah, total, metode bayar, kembalian, NPWPD bila diisi.
- **BR-04-13** Pesanan QR, setelan MOD_TABLE_QR per outlet (`outlet_module.config`) yang diatur Owner/Manager: cara bayar default
  di kasir (pilihan: kasir / online / pilihan pelanggan; online butuh QRIS dinamis aktif); pesanan tanpa bayar online default wajib
  diterima staf sebelum produksi (bisa dimatikan = langsung masuk produksi); peringatan belum diterima default menit ke-5 (rentang 1–29),
  batal otomatis (`rejected`, lewat facade core-pos) default menit ke-10 (rentang 5–30, harus > peringatan).
- **BR-04-14** Pisah bill memindahkan baris ke order baru di sesi meja yang sama; gabung bill hanya untuk order belum lunas [S10].
- **BR-04-15** Model cetak (aturan sistem). Pangkas U5 hanya membatasi scope story cetak onboarding (G1-10) ke struk kasir; salinan
  pesanan dan routing stasiun di luar G1, tetapi memakai jalur yang sama (`PrinterAdapter`, render murni, `print_job`). Tiket KDS tetap (BR-05-2). **Online:** server sumber kebenaran; struk dan salinan pesanan menjadi `print_job`
  (`origin=server`) yang diarahkan `print_route` ke printer, lalu diambil perangkat host printer lewat SSE.
  **Cetak otomatis** = setelan `print_route.auto_print` per rute (default ya untuk `receipt`, `order_copy`, `shift_report`; ERD §5):
  `ya` → dalam transaksi `OrderPaid` core-pos memanggil facade `CoreDevice.enqueuePrint(tx, renderPayload)` (data struk dikirim lewat
  payload; core-device tidak membaca `pos.*`), yang membuat `print_job` rute itu; `tidak` → tidak ada job
  sampai kasir mengetuk "Cetak" (juga untuk cetak ulang). Salinan pesanan hanya dibuat bila rute `order_copy` dipasang (lazim saat
  MOD_KDS nonaktif; bila aktif, tiket stasiun menggantikannya).
  **iPad/AirPrint:** Safari iOS memblokir cetak tanpa gestur pengguna ([Apple Developer Forums](https://developer.apple.com/forums/thread/87624)),
  jadi printer `airprint` hanya untuk job yang dipicu ketukan di iPad itu sendiri: `window.print()` dipanggil sinkron di handler ketukan
  ("Bayar" saat offline, atau "Cetak"), lalu dialog cetak (+1–2 ketuk); struk dan salinan pesanan digabung dalam satu dokumen. Pada iPad,
  `auto_print=ya` berarti tombol "Cetak" langsung tampil setelah lunas; `auto_print=tidak` berarti tombol itu tidak muncul otomatis
  setelah lunas dan cetak hanya tersedia dari daftar nota shift. Rute tanpa operator (tiket stasiun, struk dari perangkat lain)
  wajib ke printer Bluetooth/USB di Android/Print Station; core-device menolak rute `station:<id>` ke printer `airprint`.
  **Offline:** POS mencetak struk (mengikuti `auto_print` di snapshot) dan salinan pesanan (otomatis bila outlet punya rute `order_copy` atau
  stasiun KDS, aturan sistem, karena tiket stasiun tidak terkirim) langsung ke printer yang tersambung ke perangkat itu (Android Bluetooth/USB; iPad AirPrint di LAN lewat ketukan "Bayar").
  **Saat sinkron:** server mencatat `print_job` `origin=offline_local` berstatus `printed` dalam transaksi order yang sama, tanpa
  mencetak ulang. iPad offline tanpa printer AirPrint di LAN tidak bisa mencetak: struk hanya tampil di layar dan bisa dicetak ulang
  setelah online (job `server` biasa).
- **BR-04-16** Pembulatan tunai tidak pernah menghasilkan tagihan 0: bila kelipatan ke
  bawah dari total = 0 (total > 0 tetapi < kelipatan), total tidak dibulatkan (pembulatan 0, ditagih = total). Contoh: kelipatan 1.000,
  total Rp800 → ditagih Rp800, bukan Rp0. Alasan: item murah (air mineral, topping) tetap bisa dibayar, pendapatan & PB1 tidak hilang, dan
  `payment.amount > 0` (ERD §4). Aturan sistem, bukan setelan; berlaku sama di server dan POS (`applyCashRounding`, CORE_POS-001).

## Pengecualian
- QRIS kedaluwarsa/gagal → order tetap `open`, kasir pilih metode lain; saldo terpotong tapi `expire` → cek Status API, lalu refund manual.
- Ketuk ganda → kunci idempoten. Item habis → void baris "stok habis". Printer gagal → job `failed`, cetak ulang; order tetap sah.

## Domain event
`OrderSubmitted`, `OrderPaid`, `OrderLineVoided`, `OrderVoided`, `OrderRefunded`, `OrderReady`, `OrderServed`.

## Modul opsional nonaktif
TABLE_QR nonaktif → tidak ada meja/QR; order bisa disimpan "atas nama" (open bill tanpa meja). CRM nonaktif → tanpa member,
poin, promo otomatis; diskon manual tetap ada. DELIVERY nonaktif → pesanan GoFood/GrabFood diinput manual sebagai kanal
aggregator dengan metode bayar "aggregator". KDS nonaktif → tanpa tiket; kasir menandai siap/diserahkan manual (S11).

## Android vs iPad
Struk online: `print_job` server, dicetak otomatis oleh Android host Bluetooth/USB (atau Print Station); iPad + AirPrint hanya lewat
ketukan "Cetak" di iPad itu (BR-04-15). Struk offline
(BR-04-15): Android ke printer Bluetooth/USB-nya; iPad hanya bila ada printer AirPrint di LAN. Offline tunai di keduanya; iPad hanya bila PWA di Home Screen.
