# Seleksi Fitur per Interface — Seduhin
_2026-12-04 · business-analyst (§1–8), project-manager (Dampak ke roadmap) · sumber: `KEPUTUSAN.md`, `plan/ROADMAP.md` §2b (U1–U5), BP-01..09, `data/ERD.md` §5, `stories/*`,
prototipe branch `main` (`pos.html`, `index.html`), riset [1]–[22] + [S5][S6][S10][S12][S13] (`processes/README.md`). W* = wajib hanya bila modulnya (TABLE_QR/KDS) tidak dipangkas._

**Prinsip seleksi.** (1) Fitur MVP harus dipakai tiap transaksi atau tiap hari oleh kafe pilot, atau mencegah salah uang/pajak.
(2) Kasir menyelesaikan transaksi dengan ketukan minimal; layar/field yang jarang dipakai disembunyikan atau ditunda.
(3) Kebijakan per kafe = setelan berdefault (ERD §5), tanpa wizard. (4) Hormati batasan: Rp0, BYO-keys, offline hanya `/pos`, U1–U5.
Legenda: **Frek** T = tiap transaksi, H = harian, M = mingguan, J = jarang · **Dampak** U = uang, W = waktu, K = kesalahan ·
**Kelas** W = Wajib MVP, N = Nanti (pasca-pilot/Fase 2–3), B = Buang.

## 1. POS kasir (`apps/staff` `/pos`, tablet Android Chrome + iPad Safari)
| # | Fitur | Masalah | Frek | Dampak | Story/biaya | Kelas | Bukti |
|---|---|---|---|---|---|---|---|
| P1 | Login PIN pilih nama, PIN 6 digit kirim otomatis, tombol Kunci | ganti kasir cepat, transaksi tercatat per orang | H | U,K | CORE_IAM-001 | W | BR-01-9 |
| P2 | Buka shift, kas awal terisi default | laci siap, kas awal tercatat | H | U | CORE_SHIFT-001 | W | [S5] |
| P3 | Grid tile teks + filter kategori (tanpa foto) | cari item cepat | T | W | CORE_POS-003 | W | [21] |
| P4 | Sheet varian + modifier, varian/opsi default sudah terpilih | pesanan kopi berkustom | T | W,K | POS modifier ×1, CATALOG modifier ×2 | W | [20], F3 |
| P5 | Catatan item (di balik 1 ketuk) + nama panggilan opsional (`order.label`) | permintaan khusus, memanggil pelanggan | H | K | dalam P4/CORE_POS-003 | W | BR-05-7 |
| P6 | Ubah qty/hapus baris yang belum di-submit/disimpan sebagai open bill, tanpa PIN | salah ketuk | T | W | CORE_POS-003 | W | BR-04-9, F6 |
| P7 | Tipe layanan dine-in/take away (ingat pilihan terakhir perangkat) | PB1/laporan per tipe | T | K | +0 | W | BR-04-1 |
| P8 | Tunai: tombol Uang pas + nominal cepat dinamis (dari total setelah pembulatan tunai) + kembalian besar | hitung kembalian, antre | T | U,W | CORE_POS-002/003; nominal cepat di POS QRIS/EDC | W | [1][2][3][22], F8 |
| P9 | QRIS statis/EDC dikonfirmasi kasir (+4 digit ref, setelan) | metode bayar dominan | T | U | POS QRIS/EDC ×1 | W | [18][S12] |
| P10 | Metode "GoFood/GrabFood/ShopeeFood" (harga POS, terdaftar nonaktif) | catat order ojol tanpa modul DELIVERY | H | U | G1-4 (+0) | W | BP-04, F7 |
| P11 | Struk tercetak otomatis (`auto_print`; iPad AirPrint: tombol Cetak + dialog) + cetak ulang dari daftar nota shift | bukti bayar, printer macet | T | K | G1-10 ×2 | W | BR-04-15, F2 |
| P12 | Open bill: simpan (nama/no. meja teks), tambah item, lunasi | dine-in bayar belakangan | H | W | POS open bill ×2 | W | [17] |
| P13 | Diskon manual per order (%/Rp) + komplimen baris; PIN di atas batas peran | promo, komplimen terkendali | H | U | POS diskon ×1 | W | BR-04-5 |
| P14 | Void baris/order (alasan + PIN, online) | pesanan batal | H | U,K | POS void ×1 | W | [S6] |
| P15 | Refund **penuh** (alasan + PIN, online) | salah metode/komplain setelah lunas | M | U | POS refund ×1 | W | [S6] |
| P16 | Kas masuk/keluar + kategori | beli es/galon dari laci | H | U | SHIFT ×1 | W | BR-03-7 |
| P17 | Tutup shift hitung buta (input total) + laporan shift tercetak | selisih kas | H | U | SHIFT ×2 | W | [S5][22] |
| P18 | Tandai varian habis (tekan lama tile), berlaku sampai tutup hari | menolak pesanan yang tidak bisa dibuat | H | K | CATALOG stok habis ×1 | W | BR-02-10 |
| P19 | Offline: order + tunai, indikator antrean, cetak lokal | internet putus | J | U | offline ×5 | W | ARCH §7 |
| P20 | Terima/tolak pesanan QR (bunyi + daftar) | pesanan QR masuk | H | W | ikut TABLE_QR | W* | BR-04-13 |
| P21 | Split tender (tunai + QRIS dalam satu nota) | pelanggan kurang tunai | M | U | +1 | N | BR-04-6 |
| P22 | Refund parsial; pisah/gabung bill; pindah meja | grup bayar sendiri-sendiri (counter: bayar per orang saat pesan) | M | W | +2–3 | N | [S10] |
| P23 | Tombol kasir "Siap" per order (KDS nonaktif atau stasiun mode `ticket`) | tanpa ini pelanggan QR tak pernah melihat "siap" (Q4) | H | W | ikut TABLE_QR (+0 di story TABLE_QR) | W* | BP-04.S11, BR-05-5 |
| P24 | Buka laci tanpa transaksi; kalkulator per pecahan | tukar uang; hitung kas | H | U | +1 | N | BP-03.S5–S6 |
| P25 | Cari menu (ketik); member/poin/voucher; struk WA/email; harga per kanal ojol | — | M | — | CRM F2, DELIVERY F3 | N | — |
| P26 | Foto di tile; item harga terbuka (custom amount) | foto memperlambat pindai & membesarkan snapshot offline; harga terbuka melewati katalog & audit harga | — | K | — | B | BR-02-4 |
| P27 | KPI omzet/rating di layar kasir, ganti tema, simulasi order, inspector JSON (prototipe) | data pemilik terlihat staf; alat demo | — | — | — | B | prototipe |

**Alur tercepat (target, diukur Playwright di kedua perangkat):** A. 3 item tanpa modifier + tunai uang pas **≤5 ketuk** (3 item + Uang pas + Bayar;
majoo 7 [1], Square tablet 6 [2][3]). B. 1 item + varian + 2 modifier + uang pas **≤7** (≤5 dengan opsi default F3). C. 3 item + tunai berkembalian
**≤5** lewat nominal cepat (majoo ±7 + ketik [1]). D. 3 item + QRIS statis **≤10** dengan 4 digit ref (≤6 bila setelan ref dimatikan).
E. Ganti kasir **≤8** (Kunci + nama + 6 digit). F. Tandai habis **≤2**. Pratinjau total <100 ms (fungsi lokal). Dasar: 10–15 dtk ekstra per order
≈ 20 transaksi hilang per jam sibuk [19].

## 2. KDS dapur/bar (`apps/staff`, MOD_KDS; pangkas ke-2 = tiket cetak saja)
| # | Fitur | Masalah | Frek | Dampak | Story/biaya | Kelas | Bukti |
|---|---|---|---|---|---|---|---|
| K1 | Rute kategori → stasiun (bar/dapur) + stasiun bawaan | minuman ke bar, makanan ke dapur | T | K | KDS tiket ×1 | W | BR-05-1, BR-02-12 |
| K2 | Tiket cetak per stasiun (default `ticket`) | kafe kecil tanpa tablet tambahan | T | W | KDS tiket | W | [8] |
| K3 | Layar grid tiket FIFO, real-time + catch-up `since` | tiket hilang/basah | T | K | KDS layar ×2 | W | [8] |
| K4 | **Bump 1 ketuk → siap**, urungkan 5 dtk di klien (aturan sistem; Square 3 dtk [4]) | barista sibuk, tangan basah | T | W | dalam K3 | W | [4][5], BR-05-5, F1 |
| K5 | Timer warna peringatan/terlambat + bunyi tiket baru | pesanan terlupa | T | W | dalam K3 (setelan ada) | W | [7] |
| K6 | Item batal dicoret + slip BATAL | membuat minuman yang sudah dibatalkan | H | U | dalam K2/K3 | W | BR-05-6 |
| K7 | Recall tiket selesai + cetak ulang | salah bump, kertas macet | H | K | dalam K3 | W | [4][6] |
| K8 | Penanda `late_sync` | tiket ganda setelah offline | J | K | aturan sistem | W | BR-05-10 |
| K9 | Status per item; jumlah total per item tertunda (all-day); rute per produk | batching, pengecualian rute | H | W | +2 | N | [4][5] |
| K10 | Layar status pelanggan/expo; printer label cup | — | T | W | +2, perangkat tambahan | N | [8] |
| K11 | Ketuk "Mulai" (`in_progress`) sebagai langkah wajib; kanban 4 lajur prototipe; bump bar | +1–3 ketuk per tiket tanpa nilai bagi kafe kecil | — | W | — | B | [4][7], F1 |

**Alur tercepat:** tiket tampil ≤2 dtk (p95) setelah `OrderSubmitted`; tandai siap **1 ketuk** (Square 1 [4], majoo ≥3 [7]); recall **≤2 ketuk**.

## 3. Backoffice pemilik/manajer (web, `apps/staff`; responsif HP)
| # | Fitur | Masalah | Frek | Dampak | Story/biaya | Kelas | Bukti |
|---|---|---|---|---|---|---|---|
| B1 | Login email + ganti sandi wajib; tenant/outlet terpilih otomatis bila satu | akses aman | H | — | G1-2 | W | BR-01-9 |
| B2 | **Dasbor hari ini = halaman pertama**: net, jumlah nota, rata-rata, per metode, 5 item teratas, shift terbuka, `close_pending` | pemilik cek omzet dari HP | H | U | REPORT ×1 | W | [16] |
| B3 | Rekap per tanggal (BR-09-4) + daftar nota, void/refund/diskon, selisih kas per kasir | kebocoran & kecurangan | H | U | REPORT ×1 | W | [S13][22] |
| B4 | Ekspor CSV rentang tanggal (bahan SPTPD/PBJT) | lapor pajak bulanan | M | U | dalam REPORT | W | BP-09.S7 |
| B5 | Katalog CSV ekspor → edit → impor (varian + modifier) | ubah menu/harga tanpa UI CRUD | M | W | G1-7, CATALOG modifier | W | U1 |
| B6 | Staf + 5 peran bawaan + PIN | onboarding staf | M | K | G1-6 | W | U2 |
| B7 | Setelan outlet satu halaman: profil & struk, pajak/SC, shift, metode bayar aktif, jam tutup hari | default perlu ditinjau sekali | J | U | G1-1, G1-5, +1 (bagian shift/metode) | W | U4 |
| B8 | Perangkat: kode pairing, daftar, cabut; printer struk | onboarding perangkat | J | K | G1-3, G1-10 | W | BR-01-10/11 |
| B9 | Stasiun KDS (mode, ambang) · meja + cetak QR | konfigurasi modul | J | — | ikut KDS / TABLE_QR | W* | BR-05-2 |
| B10 | Harga per outlet | pilot 1 outlet memakai harga dasar | J | U | −1 story | N | F4 |
| B11 | Rekap PBJT bulanan khusus; rekonsiliasi settlement; dasbor brand/tren/per jam/kanal; email ringkasan harian | — | M | U | +3–4 | N | BP-09 |
| B12 | Editor peran; UI CRUD katalog + foto; toggle modul; audit log lengkap; tombol Tutup Hari manual; kunci Midtrans | jarang, ada jalur CLI/CSV/job | J | — | +5–6 | N | U1, U2, BR-09-2 |
| B13 | Inventori, PO, CRM, akuntansi, delivery | — | — | — | F2–3 | N | KEPUTUSAN §2 |
| B14 | Halaman langganan/tagihan; KPI rating & grafik dekoratif | invoice pilot manual | — | — | — | B | KEPUTUSAN §1 |

**Alur tercepat:** penjualan hari ini **0 klik** setelah login (majoo 4 klik [16]); rekap tanggal lain **≤2 klik**; ekspor CSV **≤3 klik**.

## 4. QR self-order pelanggan (`apps/order`; Fase 1, kandidat pangkas ke-1)
| # | Fitur | Masalah | Frek | Dampak | Story/biaya | Kelas | Bukti |
|---|---|---|---|---|---|---|---|
| Q1 | Scan QR meja → menu langsung, tanpa install, login, atau isi data | friksi; banyak tamu tidak suka repot dengan HP | T | W | TABLE_QR ±6 | W* | [9][11][12][13] |
| Q2 | Menu per kategori + status habis real-time | pesan item yang habis | T | K | dalam TABLE_QR | W* | [14] |
| Q3 | Varian/modifier/catatan; keranjang; kirim; nama opsional | pesanan akurat | T | K | dalam TABLE_QR | W* | [9] |
| Q4 | Status: menunggu diterima → diterima → siap | "pesanan saya sampai?" | T | W | dalam TABLE_QR | W* | BR-04-13 |
| Q5 | Bayar di kasir (default) + tambah pesanan di sesi meja yang sama | ronde kedua tanpa scan ulang | H | U | dalam TABLE_QR | W* | [10], BR-04-13 |
| Q6 | Wajib diterima staf + batal otomatis + batas kirim per meja | pesanan iseng/spam | H | U | dalam TABLE_QR | W* | BR-04-13 |
| Q7 | Bayar online QRIS dinamis; foto produk; panggil pelayan/minta bill; struk digital; bahasa Inggris; member/voucher | — | H | W | Midtrans, +3, CRM F2 | N | [11][14] |
| Q8 | Beranda event/carousel, kartu stamp, upsell "pairing", rating bintang, pilih outlet, delivery/slot pickup, akun & riwayat (prototipe `index.html`) | menambah layar sebelum pesan; QR sudah memuat outlet+meja | — | W | — | B | [12][15] |

**Alur tercepat:** scan → kirim 2 item tanpa modifier **≤4 ketuk** (item, item, Keranjang, Kirim; pola Livin' Merchant [9]); menu interaktif
≤3 dtk di 4G (QR yang lambat dikeluhkan pelanggan [15]).

## 5. CLI operator platform (di server, `docker compose exec api node dist/cli.js …`)
| # | Fitur | Masalah | Frek | Dampak | Story/biaya | Kelas | Bukti |
|---|---|---|---|---|---|---|---|
| C1 | `provision:tenant` | daftarkan kafe pilot | J | — | PLATFORM-004 | W | ADR-002 |
| C2 | Reset kata sandi owner | owner lupa sandi | J | — | G1-9 | W | ADR-002 |
| C3 | Ubah izin peran & batas diskon per peran | pengganti editor peran (U2) | J | U | G1-11 | W | BR-01-6, F5 |
| C4 | Aktif/nonaktif modul per outlet (cek matrix, `OutletModuleEnabled`) | pengganti toggle modul | J | — | story ModuleGuard (+0) | W | BR-01-3, F5 |
| C5 | Kuota outlet, status langganan, setelan platform; daftar tenant/kesehatan | — | J | — | +1–2 | N | BR-01-2/13 |
| C6 | UI admin web; masuk sebagai owner (impersonate) | — | — | — | — | B | ROADMAP §3 (>10 tenant); risiko akses lintas tenant |

**Alur tercepat:** tiap operasi = **1 perintah** dengan ringkasan hasil + baris audit; tanpa langkah SQL manual.

## 6. Ringkasan
| Interface | Wajib | Nanti | Buang |
|---|---|---|---|
| POS kasir | 21 (P20, P23 ikut QR) | 4 baris (±9 fitur) | 2 baris (6 fitur) |
| KDS | 8 | 2 baris (5 fitur) | 1 baris (3 fitur) |
| Backoffice | 9 (B9 ikut modul) | 4 baris (±16 fitur) | 1 baris |
| QR self-order | 6 (semua ikut keputusan pangkas QR) | 1 baris (6 fitur) | 1 baris (7 fitur) |
| CLI operator | 4 | 1 baris | 1 baris |

## 7. Keputusan seleksi F1–F8 (isi final; berlaku setelah putusan PM + supervisor r2)
| # | Isi final | Bukti | Diterapkan di |
|---|---|---|---|
| F1 | KDS: bump 1 ketuk `new → ready`; urungkan 5 dtk di klien (aturan sistem, tanpa transisi server); timer berhenti di `ready`; `in_progress` opsional; recall `ready → in_progress`; `served` hanya bila ada yang menandai diserahkan; stasiun `ticket` jadi `ready` dari `OrderReady` (tombol "Siap" kasir, P23) | Square/Toast 1 ketuk [4][5]; majoo ≥3 ketuk [7] | BR-05-5/6, BP-05.S3–S5, ERD §3 `kds_ticket` |
| F2 | Setelan `device.print_route.auto_print` per rute, default **ya** untuk `receipt`, `order_copy`, `shift_report`; `ya` = `print_job` dibuat saat `OrderPaid`, `tidak` = tombol "Cetak". Salinan pesanan hanya bila rute `order_copy` dipasang (KDS nonaktif); offline tetap tercetak otomatis. iPad AirPrint: hanya job dari ketukan di iPad itu (`window.print()` sinkron, dialog +1–2 ketuk); tiket stasiun & struk dari perangkat lain wajib ke Print Station Android | Square menanyakan struk per transaksi [2]; Safari iOS memblokir cetak otomatis ([Apple](https://developer.apple.com/forums/thread/87624)) | BR-04-15, ERD §3–§5 core-device, G1-10 |
| F3 | `catalog.modifier_group` (`min_select`/`max_select`) + `modifier_option.is_default`; opsi default aktif ≤ `max_select`; grup wajib tanpa default tetap meminta pilihan; kolom CSV `modifier.csv` | Toast default modifier [20] | BR-02-3, BR-02-13, ERD §4, story CATALOG modifier, G1-7 |
| F4 | Tunda ke pasca-pilot: jalur tulis harga per outlet (CSV/API), refund parsial, split tender, buka laci tanpa transaksi, kalkulator per pecahan, tombol Tutup Hari manual (job BR-09-2 tetap). `outlet_price.price` tetap kolom nullable, tanpa migrasi | pilot 1 outlet (KEPUTUSAN §2); frekuensi M/J | ROADMAP §2b (PM) |
| F5 | C3 = story CLI G1-11; C4 = digabung ke story ModuleGuard (aktivasi `outlet_module` + cek matrix + `OutletModuleEnabled`) | U2, BR-01-3/6 | ROADMAP G1 (PM); addendum ADR-002 (PM) |
| F6 | Baris belum di-submit/belum disimpan sebagai open bill dihapus bebas; order offline di antrean & baris `submitted_at` terisi wajib void | void = data tercatat | BR-04-9 |
| F7 | Seed metode bayar outlet baru (kunci `code`): `cash`, `qris_static`, `edc` aktif (`requires_reference` ya); `gofood`/`grabfood`/`shopeefood` nonaktif; aktif/nonaktif = setelan Owner (G1-5b). Seed E1 tetap Tunai saja | 94% responden memakai QRIS sebulan terakhir, terutama F&B [18] | G1-4, ERD §4–§5 |
| F8 | Nominal cepat tunai (aturan sistem), dihitung dari total **setelah pembulatan tunai** (`cash_rounding_*`): Uang pas + kelipatan berikutnya dari 10.000/20.000/50.000/100.000 yang > total, unik, maks 4 tombol selain Uang pas, + keypad | tombol pecahan cepat mengurangi salah kembalian [22]; [1][2] | AC story POS QRIS/EDC (layar bayar sama); AC2 CORE_POS-003 tidak dibuka ulang |

**Putusan supervisor r2** (2026-12-04)
| # | Putusan | Catatan |
|---|---|---|
| F1 | Terima, diubah | siklus final di ERD §3; P23 naik N → W* |
| F2 | Terima, diubah | default `order_copy` = ya; perilaku iOS + rute tanpa operator ke Print Station |
| F3 | Terima, diubah | atribut grup/opsi + aturan default di ERD §4; setiap perubahan menaikkan `catalog_version` |
| F4 | Terima | hanya jalur tulis CSV/API harga outlet yang ditunda; tanpa migrasi |
| F5 | Ubah | G1-11 + C4 digabung ke story ModuleGuard; perlu addendum ADR-002 untuk CLI pada tenant yang sudah ada (diajukan PM) |
| F6 | Terima, diubah | rumusan BR-04-9 di atas |
| F7 | Terima, diubah | kolom `code` + seed idempoten; aktif = setelan Owner |
| F8 | Ubah | dari total setelah pembulatan tunai; masuk story POS QRIS/EDC |

## 8. Referensi
[1] majoo, bayar tunai uang pas/custom: https://majoo.id/panduan-pengguna/detail/65 · [2] Square, Accept cash and other tender: https://squareup.com/help/ie/en/article/5177 ·
[3] Square Community, exact cash amount on tablets: https://community.squareup.com/t5/Payments-Troubleshooting/Entering-exact-cash-amounts-on-cash-sales/td-p/116181 · [4] Square, Complete orders with Square KDS (1 ketuk, urungkan 3 dtk, recall; Seduhin memakai 5 dtk, BR-05-5): https://squareup.com/help/us/en/article/8171-complete-orders-with-square-kds ·
[5] Toast, Item and Order Fulfillment on KDS: https://support.toasttab.com/en/article/Item-and-Order-Fulfillment-on-KDS · [6] Toast, Recall/unfulfill tickets: https://doc.toasttab.com/doc/platformguide/adminRedisplayingTickets.html ·
[7] majoo, Kitchen Display (status, timer 3/5 mnt): https://majoo.id/panduan-pengguna/detail/259 · [8] TouchBistro, Kitchen printers vs KDS: https://www.touchbistro.com/blog/kitchen-printers-vs-kds ·
[9] Bank Mandiri Livin' Merchant, QR Meja: https://bankmandiri.co.id/livin-merchant/cara-terima-pesanan/qr-meja · [10] majoo, Pesan di Tempat bayar di kasir: https://majoo.id/panduan-pengguna/detail/629 ·
[11] ESB Order (tanpa instalasi, bayar di kasir/QRIS): https://www.esb.id/en/solusi/produk/order · [12] Toast, survei 850 tamu tentang menu QR: https://pos.toasttab.com/blog/on-the-line/qr-code-menu-insights ·
[13] PYMNTS, pemesanan QR di meja turun 42%→25%: https://www.pymnts.com/restaurant-technology/2022/restaurants-nix-qr-code-pymnts-research-reveals/ · [14] Milieu Insight, menu QR Asia Tenggara (72% suka menu digital, 47% ingin status ketersediaan): https://mili.eu/insights/5-must-haves-for-qr-code-menus-that-diners-crave ·
[15] Studi kasus Porch Caffe Bengkulu (pemesanan QR dinilai lambat): https://bajangjournal.com/index.php/JCI/article/download/10526/8289/21428 · [16] majoo, Ringkasan Penjualan (4 klik menu): https://majoo.id/panduan-pengguna/detail/184 ·
[17] majoo, Simpan order/open bill: https://majoo.id/panduan-pengguna/detail/56 · [18] Populix 2024 via Fortune IDN, pemakaian QRIS: https://www.fortuneidn.com/finance/digitalisasi-masif-survei-73-konsumen-pilih-transaksi-pakai-qris-00-4pj81-57qkbg ·
[19] Global Payments, slow POS tech (10–15 dtk/order ≈ 20 transaksi/jam sibuk): https://www.globalpayments.com/en-gb/insights/fast-food-pos-system-fixing-slow-tech · [20] Toast, Configure modifier behavior (default modifier): https://support.toasttab.com/en/article/Required-Optional-Modifiers ·
[21] Toast, Quick Order screens: https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens · [22] HashMicro, laporan tutup kasir (saran kembalian otomatis): https://www.hashmicro.com/id/blog/laporan-tutup-kasir/

## Dampak ke roadmap
_2026-12-04 · project-manager · dasar: ROADMAP §2b (±48), KEPUTUSAN §7, Gantt `d458050`, git log 2–4 Des. ROADMAP/Gantt belum diubah (lihat usulan di bawah).
S = melewati wilayah PM, berlaku setelah koreksi supervisor._

| # | Putusan PM | Alasan / syarat | S |
|---|---|---|---|
| F1 | Terima | 1 ketuk sesuai riset; `in_progress` tetap ada di siklus (opsional), jadi metrik waktu saji Fase 2 tidak butuh migrasi | ya: siklus `kds_ticket`, BR-05-5 |
| F2 | Terima | +0 di G1-10. Catatan: iPad + AirPrint tetap membuka dialog cetak Safari (+1 ketuk); otomatis penuh hanya lewat Print Station/`print_job`. Target ketuk A–D diukur per jalur cetak | ya: perilaku iOS, Katalog setelan |
| F3 | Terima | +0: atribut + kolom CSV masuk CATALOG modifier dan G1-7; G1-7 dikerjakan setelah skema modifier | ya: ERD core-catalog |
| F4 | Terima | Hanya harga per outlet yang terhitung di ±48 (−1); sisanya pagar scope (+0). Harga outlet = migrasi aditif sebelum outlet ke-2 | — |
| F5 | Ubah | C3 (izin + batas diskon per peran) = story CLI baru **G1-11** (+1); PLATFORM-004 AC6 sudah mengandalkannya. C4 (aktivasi modul + cek matrix) digabung ke story ModuleGuard (+0): guard tanpa jalur aktivasi tak bisa diuji | ya: matrix lintas modul |
| F6 | Ubah | Rumusan: baris keranjang yang belum di-submit/disimpan sebagai open bill dihapus bebas; order offline yang sudah masuk antrean = tercatat | — |
| F7 | Terima | +0 di G1-4 (seed); ojol diaktifkan lewat setelan outlet G1-5b | ya: seed ERD §4 |
| F8 | Ubah | Aturan diterima, tetapi AC2 CORE_POS-003 (E1, sedang review) tidak dibuka ulang sebelum E2E 6 Des; jadi AC story POS "QRIS statis/EDC" (layar bayar sama), +0 | — |

| Aksi | Story/blok | Δ | Alasan |
|---|---|---|---|
| Pangkas | CATALOG harga per outlet (B10) | −1 | pilot 1 outlet (F4) |
| Tambah | G1-11 CLI izin peran + batas diskon (C3) | +1 | U2 tanpa jalur ubah izin (F5) |
| Tambah | G1-5b Setelan outlet: shift, metode bayar aktif, profil & struk (B7) | +1 | G1-5 hanya pajak (U4); ref QRIS/ojol diatur sebelum go-live. Bila tertinggal: turun ke CLI |
| Tambah | IAM batas gagal PIN + buka kunci Manager (di luar seleksi ini) | +1 | syarat supervisor CORE_IAM-001 "sebelum pilot", belum ada di ±48 |
| Tambah, geser | REPORT ekspor CSV + daftar nota (B4) | +1 | B2–B4 tak muat 2 story ≤1 hari; CSV baru perlu saat tutup bulan pertama → dikerjakan **selama pilot** |
| Gabung | C4→ModuleGuard · F3→CATALOG modifier + G1-7 · F7→G1-4 · F2→G1-10 · F8→POS QRIS/EDC | 0 | tanpa story baru |
| **Net** | | **+3** (+2 sebelum go-live) | |

Rumus ROADMAP: Fase 1 mulai mg 3, +0,5 mg libur, +1 mg kesiapan → selesai mg ⌈2 + N/kapasitas + 1,5⌉; go-live = selesai + ≤1 mg.

| Skenario | Story sebelum → sesudah (sebelum go-live) | Selesai @5–7/mg | Go-live |
|---|---|---|---|
| Tanpa pangkas | ±48 → ±51 (50) | mg 11–14 | mg 12–15 (Ramadan; mg 15 = pekan Lebaran ±10 Mar, tidak layak → ±mg 16) |
| Pangkas ke-1 QR | ±42 → ±45 (44) | mg 10–13 | mg 11–14 (Ramadan) |
| QR + KDS penuh | ±39 → ±42 (41) | mg 10–12 | mg 11–13; mg 10 hanya bila ≥7,5/mg |
| Bila kalibrasi 8 Des membuktikan ≥10 Done/mg | 50 · 44 | mg 9 · mg 8 | mg 9–10 · mg 9 (sebelum Ramadan, tanpa pangkas KDS) |

Velocity E1 (2–4 Des): 7 story APPROVED/review dalam 3 hari (±2/hari mentah), tetapi 0 Done (CI merah, integrasi, uji QA, limit akun).
Kapasitas 5–7/mg tetap dipakai sampai kalibrasi 8 Des. Kesimpulan: seleksi fitur menambah ±2 story sebelum go-live (batas atas mundur ±1 mg),
urutan pangkas KEPUTUSAN §7 tidak berubah; keputusan pangkas tetap di gerbang scope mg 4 (28 Des) dengan velocity nyata.

**Urutan & paralel:** G1-11 setelah PLATFORM-004 (pola CLI + `sys_fn` sama) dan paralel dengan G1-9 · G1-5b setelah G1-4/G1-5 (halaman
setelan yang sama; FE satu halaman, BE per modul pemilik setelan) · PIN lockout lanjutan paralel dengan G1-6 (BE IAM) · F3 sebelum G1-7.
Target ketuk diukur Playwright Chromium + WebKit, lalu dikonfirmasi manual di tablet Android dan iPad nyata (WebKit ≠ Safari iPad).

**Usulan perubahan ROADMAP (diterapkan sesi utama, bukan di sini):**
1. §2b tabel G1: tambah G1-5b dan G1-11; isi minimum G1-4 + metode bayar (F7), G1-7 + kolom modifier/`is_default` (F3), G1-10 + `auto_print` (F2).
2. §2b hitung ulang: Platform lanjutan 7→8 (+PIN lockout) · G1 10→12 · CATALOG 4→3 · REPORT 2→3 (1 selama pilot) · Total ±48→±51 (±50 sebelum go-live).
3. §2b tabel skenario, §1 baris Tahap 1–2, §4 risiko Ramadan: pakai angka tabel di atas.
4. Gantt: p1 "±42"→"±44"; W1.1 note "6 story"→"7 (+PIN lockout)"; W1.2 tambah G1-5b, G1-11; W1.4 CATALOG "4"→"3 (harga outlet ditunda)";
   W1.5 REPORT "2"→"2 + 1 selama pilot"; W2.1 tambah "REPORT ekspor CSV (sebelum tutup bulan pertama)"; milestone go-live mg 12 tetap.
5. LOG §4 baris proyeksi; KEPUTUSAN §7 "target pilot ±mg 8–10" diselaraskan setelah kalibrasi 8 Des. BA: F1/F6 ke BR-05-5/BR-04-9, F2/F3/F7 ke ERD setelah supervisor.
