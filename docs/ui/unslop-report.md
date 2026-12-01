# Unslop: prototipe KOTA Coffee (app pelanggan + POS)

Metode: skill unslop (Damir Sokolovsky, @heydamir, CC BY 4.0). Render dicek dengan Chrome headless (beranda terang/gelap, POS terang).

**Tingkat slop: berat.** Ada di semua lapisan: warna, tipografi, copy, motion dan dekorasi. Jadi dijalankan proses penuh, dengan merek KOTA (matcha) tetap dipakai.

## Direction
- **Produk:** aplikasi pesan dari meja/QR untuk tamu KOTA Coffee, plus POS untuk barista dan kasir.
- **Karakter:** hangat, cepat, tidak ribet.
- **Dunia:** meja bar kopi: gelas kertas, struk, matcha dan biji sangrai.
- **Momen:** foto produk dan sheet detail menu (warna per item), poster event musiman di beranda.
- **Signature:** garis sobek struk (dashed) hanya di tempat uang dijumlahkan atau tiket dicetak (total keranjang, struk, tiket POS, total kasir).

## Audit
| Tanda | Lokasi | Status |
|---|---|---|
| Orb/blob radial lime-biru-rose di belakang konten | `.desktop-backdrop`, `.ambient-layer` (6 layar), `.inner-orb`, `.pos-orb` | Dihapus (markup + CSS) |
| Gradien lime→hijau→cyan→biru pada tombol, progress, kartu | ~60 deklarasi di styles.css, 20 di pos.css | Jadi solid, satu aksen |
| Glow berwarna (`0 0 Npx`, drop-shadow neon) | dot status, toolbar, progress, halo produk | Dihapus |
| Glass `saturate()` + highlight putih + bayangan berwarna | toolbar, dock, kartu | `saturate` dihapus, bayangan dinetralkan |
| Netral kebiruan/kehijauan, permukaan terang bernuansa hijau | `:root`, tema terang, `#edf1ee`, hairline hijau | Ramp hangat + hairline netral |
| Font display tekno (Oxanium) + Bai Jamjuree, berat 700 di 111 tempat | seluruh CSS | DM Sans 400/500, Newsreader untuk judul besar saja |
| Label huruf kapital ber-tracking | `PILIH MENU`, `MY BAG`, `ACTIVE QUEUE`, kicker | Sentence case, tracking 0 |
| Ukuran teks 9–10,5px dan setengah piksel | kicker, label | Minimal 11px, bilangan bulat |
| Sapaan + tanda seru | `Halo, Mochi!`, `HELLO, MOCHI`, toast `applied!` | Judul konteks, tanpa seru |
| Copy campur Inggris/hype | `Order Now →`, `Instant approval • Zero gateway fee.` | Bahasa Indonesia, pendek |
| Nama merek lama di UI | `GG Pay`, `KOTA COFFEE & BOTANICAL BAR` | KOTA Pay / KOTA Coffee (yang di app.js) |
| Radius super bulat (30/40/26px) | token `--radius-*`, ~150 nilai | 10/12/16/20 menurut ukuran |
| Spasi off-grid (5, 7, 13, 22px) | padding/margin/gap | Grid 4px (2px di kontrol kecil) |
| `transition: all`, easing spring, hover `scale(1.05)`, pop 1.22 | 11 + 22 tempat | Properti eksplisit, satu kurva, tekan 0.97 |
| Kartu menu dual-tone (dua warna per item) | `.notched-glass-surface`, `.special-card-media` | Permukaan netral, foto pembawa warna |
| Terlalu banyak teks aksen | kicker, poin, harga merch, KPI POS | Kembali ke peran teks; aksen untuk aksi utama, pilihan, total |
| Target sentuh POS < 44px | tab, tombol, pill kategori, qty | min-height 44px |

## Perubahan per pass
1. **Spasi:** semua padding/margin/gap dibulatkan ke grid 4px. Tidak ada nilai `.5`.
2. **Warna:** ramp gelap hangat (#12110f–#262421) dan terang (#f7f4ee/#fdfbf7). Satu aksen matcha: #1f762e (terang), #9cc98a (gelap). Gradien antar-hue, glow dan orb dihapus. Status POS hanya tampil di titik lajur.
3. **Ikon:** tidak ada emoji (★ rating tetap fungsional). Panah dekoratif yang berwarna diubah ke warna muted, dan ikon mengikuti warna teks.
4. **Copy:** UI statis dan toast di app.js/pos.js diganti ke Bahasa Indonesia sentence case tanpa tanda seru. Sapaan diganti judul konteks. Placeholder dipendekkan (`Cari menu`).
5. **Tipe:** DM Sans + Newsreader (judul halaman, nama produk, poster event). Berat 400/500, skala 11–20 + judul 28–30, `tabular-nums` global.
6. **Layout:** struktur dan urutan section tidak berubah. Nama member pindah dari h1 ke chip poin (ID tetap).
7. **Detail:** radius berjenjang, tiket/total pakai garis sobek (signature), fokus keyboard pakai outline aksen 2px.
8. **Visual:** dekorasi dibuang. Momen yang dipertahankan: foto produk, sheet detail dengan nada item, dan poster event.
9. **Motion:** satu kurva `cubic-bezier(0.22,1,0.36,1)`, tanpa spring/bounce, ada blok `prefers-reduced-motion`.

## Yang tidak diubah & saran lanjut
- Data di `menu-data.js`/`pos-bridge.js` sengaja tidak disentuh, sehingga masih ada sisa: badge kapital (`NEW LAUNCH`, `0% FEE`), label status Inggris (`Preparing your order`, `Mark Ready`), `GG Member Pay`, nama metode `GG Pay` di payload, dan gradien poster event (matcha→biru). Nama produk berhuruf kapital hanya diubah ke title case saat ditampilkan, lewat `displayName()` di app.js dan pos.js.
- Sisa jejak lama: nama class (`neon-action-btn`, `lime-neon` sebagai alias) dan ~250 aturan `[data-theme="light"]` yang tumpang tindih. Saat porting ke `apps/order` dan `apps/pos`, tulis ulang dengan token `packages/ui`, jangan salin CSS ini.
- Lapisan override ada di akhir `styles.css`/`pos.css` (blok "UNSLOP LAYER"). Kode di atasnya hasil transformasi mekanis dan perlu dicek visual per layar, terutama modal pembayaran, sheet detail dan tab Penjualan POS yang belum dirender.
