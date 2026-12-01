# 03 · Anggaran Frontend: perangkat uji & tools
_2026-12-01 · frontend-engineer · dasar: 00-rencana-pm §3–5, research/stack 02-pm & 03-supervisor · kurs Rp17.700/USD + PPN PMSE 11% · harga marketplace Tokopedia per hasil pencarian 2026-12-01, berubah cepat · **(P)** = perkiraan_

**Perangkat referensi dikunci: Xiaomi Redmi Pad 2 (11", 4/128 GB, Wi-Fi).** Ini tablet baru 11" termurah dengan Android 15+ dan Chrome terkini, jadi PWA, Web Bluetooth (BLE), WebUSB (OTG) dan Web Serial-RFCOMM (Bluetooth Classic, Chrome Android 137+) bisa dipakai. Cadangannya Samsung Galaxy Tab A9+ Wi-Fi 4/64 (Rp2,68 jt). Risikonya: penghemat baterai HyperOS bisa memutus SSE/sinkronisasi, jadi diuji di spike mgg 1.

| item | A/B/C | sekali bayar Rp | bulanan Rp | bulan aktif (1–7) | pemicu beli | sumber/(P) |
|---|---|---|---|---|---|---|
| Tablet referensi Redmi Pad 2, baru (POS) | ABC | 2.000.000 | 0 | 1–7 | Spike printer mgg 1 | Harga rilis Rp1.999.000 [1]; harga Des-26 (P). Bekas ±Rp1,5 jt (P) tanpa garansi dan baterai tak jelas. Sewa ≥Rp1,4 jt/periode [2] lebih mahal dari beli untuk 7 bln |
| Printer 58 mm Bluetooth EPPOS EP-RPP02 (kelas paling umum di kafe) | ABC | 235.000 | 0 | 1 | Spike mgg 1 | [3]. Menguji BT Classic via Web Serial |
| Printer 58 mm USB-C + BT Iware MP581RL | ABC | 370.000 | 0 | 1 | Spike mgg 1 | [4]. Menguji WebUSB dan BLE |
| Printer 80 mm autocutter Iware XS80 (USB+BT, port RJ11) | ABC | 595.000 | 0 | 1–7 | Spike mgg 1; jadi printer referensi | [5], harga varian USB+LAN; varian USB+BT (P) |
| Cash drawer RJ11 Xantri CD-X335 (dibuka lewat printer) | ABC | 259.000 | 0 | 1 | Spike mgg 1 | [6] |
| Stand tablet lipat universal | ABC | 61.000 | 0 | 1 | Bersama tablet | [7] |
| Hub USB-C OTG + PD (cetak USB sambil mengisi daya) + kabel USB-B | ABC | 150.000 | 0 | 1 | Bersama tablet | (P) |
| Kertas thermal 58 & 80 mm, ±10 roll | ABC | 100.000 | 0 | 1 | Spike mgg 1 | (P) |
| Ongkir semua item | ABC | 100.000 | 0 | 1 | – | (P) |
| KDS dan self-order diuji di HP Android/laptop pribadi | ABC | 0 | 0 | 1–7 | – | Tidak beli |
| Figma Starter (gratis), Penpot (OSS) sebagai cadangan; shadcn/ui, Tailwind, lucide, Google Fonts | ABC | 0 | 0 | 1–7 | – | Starter: tanpa Dev Mode, 3 file desain/tim [8]; cukup karena desain hidup di kode |
| Chrome remote debugging, Playwright, Vitest | ABC | 0 | 0 | 1–7 | – | OSS/gratis |

**Subtotal A = B = C = Rp3.870.000 (sekali bayar, tanpa biaya bulanan).** Tim lebih besar tidak menambah kit karena spike perangkat dikerjakan satu orang. Setelah spike, printer 58 mm yang gagal bisa dijual lagi atau dipakai pilot.

**Perangkat pilot per outlet** (tablet + printer 80 mm + drawer + stand + hub = **Rp3.065.000**/outlet):
- **Dipinjamkan kita:** 1 outlet Rp3,07 jt · 3 outlet **Rp9,2 jt** sekali bayar, dibeli mgg 6. Nilai jual kembali ±50% (P). Kalau KDS memakai layar terpisah, tambah Rp2,0 jt per outlet.
- **Dibeli tenant:** **Rp0** bagi kita. Kita cukup memberi daftar perangkat referensi. Kalau tenant sudah punya printer/drawer, cek dulu kompatibilitasnya. Usulan: tenant membeli sendiri, dan kita meminjamkan maksimal 1 kit hanya bila itu syarat outlet ikut pilot.

**Ditunda + pemicunya**
- Tablet ke-2 untuk KDS fisik, Rp2,0 jt. Pemicu: uji SSE/KDS di HP pribadi tidak representatif, atau pilot meminjam perangkat.
- Google Play Console, $25 sekali bayar = **Rp491.000** (dengan PPN 11%) [9]. Pemicu: Web Bluetooth/Web Serial gagal di perangkat referensi, atau perlu mode kiosk, dan distribusi harus lewat Play. Jalurnya TWA (Bubblewrap; tetap memakai Chrome, jadi API perangkat jalan), bukan Capacitor: WebView tidak punya Web Bluetooth/Web Serial [10] dan perlu plugin native. Untuk 1–3 outlet pilot, APK di-sideload (Rp0). Akun personal wajib uji tertutup 12 penguji selama 14 hari [9], jadi akun organisasi (D-U-N-S gratis) lebih cocok.
- Print bridge untuk printer LAN (browser tidak bisa membuka TCP mentah), Rp0–1 jt (P). Pemicu: tenant mewajibkan printer dapur LAN.
- Figma Professional ±$16/editor/bln (P). Pemicu: ada desainer khusus atau perlu Dev Mode/library tim (skenario C).
- iPad: tidak dibeli (keputusan PM).

**Pertanyaan**
1. Outlet pilot sudah punya printer/drawer? Sebutkan mereknya, supaya salah satu printer spike bisa diganti dengan model milik outlet.
2. Perangkat pilot dipinjamkan atau dibeli tenant, dan berapa outlet?
3. Apakah KDS wajib berupa layar, atau cukup tiket dari printer dapur untuk pilot? (Selisihnya Rp2,0 jt per outlet.)

Sumber: [1] inet.detik.com/consumer/d-7994491 · [2] indotrading.com/indorentalmedia1/sewa-tablet · [3] tokopedia.com/exds/original-eppos-ep-rpp02-mini-thermal-printer-bluetooth-58mm · [4] tokopedia.com/axelpos/printer-thermal-mini-dual-mode-usb-bluetooth-58mm-cetak-struk-label-stiker-iware-mp581rl-1731750327013639660 · [5] tokopedia.com/axelpos/printer-thermal-kasir-80mm-auto-cutter-usb-bluetooth-lan-iware-xs80-series-usb-lan-eef9a · [6] tokopedia.com/find/cashdrawer (Xantri CD-X335) · [7] tokopedia.com/find/dudukan-tab-kasir · [8] help.figma.com/hc/en-us/articles/13838684089751 · [9] support.google.com/googleplay/android-developer/answer/14151465 · [10] groups.google.com/a/chromium.org/g/blink-dev/c/BqUGCcurReE ; Samsung A9+ [tokopedia.com/freydisstore/...]
