# KOTA COFFEE — Full Project Documentation

> **Specialty Café Ordering Web App & Live 4-Workspace Barista POS Ecosystem**  
> Direktori Proyek: `/Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha`  
> Repository GitHub: `https://github.com/Kalais64/NTAG-DORDOR.git` (Branch: `main`, Commit `HEAD`: `a2aade7`)  
> Tanggal Dokumentasi: 1 Desember 2026

---

## 1. Ringkasan Eksekutif

**KOTA COFFEE** (sebelumnya dikembangkan dengan kode nama *GOOD GIRL*) adalah ekosistem pemesanan kafe *full-stack* tanpa dependensi eksternal (*zero-dependency*) yang terdiri dari:

1. **Aplikasi Pemesanan Pelanggan (`index.html`)** — Aplikasi web responsif bergaya **iOS Liquid Glass** dengan tema ganda (**Fresh White & Matcha Green** dan **Dark Obsidian**), 5 tab navigasi utama, halaman peluncuran produk musiman (*Event Launch Sheet*), halaman kustomisasi minuman adaptif per produk (*Product Detail Sheet*), keranjang & checkout vertikal lengkap, serta pelacakan pesanan *real-time* 4 tahap.
2. **Terminal Live Barista, Cashier & Stock POS (`pos.html`)** — Dashboard operasional 4 workspace (*Kitchen Kanban*, *Counter Cashier*, *Menu & Stock 86*, dan *Sales & QR*) yang tersinkronisasi langsung dengan seluruh perangkat pelanggan.
3. **Hybrid Real-Time Sync Engine (`server.cjs` + `pos-bridge.js`)** — Backend Node.js murni (HTTP + REST API + Server-Sent Events `/api/events` + penyimpanan atomik `data/store.json`) yang secara otomatis melakukan *fallback* mulus ke `localStorage` + `BroadcastChannel` ketika dibuka langsung secara lokal (`file://`) atau di-hosting secara statis.

### Karakteristik Teknis Utama
- **Zero Dependencies**: Tidak memerlukan `npm install`, bundler, atau framework eksternal (HTML5, CSS3, Vanilla ES6+, Node.js built-in modules).
- **26 Aset Studio PNG Transparan**: Seluruh 26 item menu menggunakan gambar RGBA transparan (`800×800`) di folder `assets/`.
- **GPU-Friendly Compositing**: Dirancang khusus agar ringan pada Apple Silicon (M4) — **0 animasi CSS `infinite`**, tanpa `filter: blur(60–90px)` pada orb besar, dan pembersihan `backdrop-filter` pada layer tersembunyi.
- **3 Mode Viewport**: Full-Width Desktop (`> 680px`), Phone View Frame Preview (`404px` via toggle `body.mobile-preview-mode`), dan Native Edge-to-Edge Mobile (`<= 680px`).

---

## 2. Arsitektur Sistem & Aliran Data

### 2.1 Diagram Arsitektur Hybrid (Full-Stack SSE & Local Fallback)

```mermaid
flowchart TD
    Cust["Customer App (index.html + app.js)"]
    POS["Barista Live POS (pos.html + pos.js)"]
    Cat["Shared Catalog (menu-data.js)"]
    Bridge["Hybrid Sync Bridge (pos-bridge.js)"]
    Server["Node.js REST & SSE Server (server.cjs :8765)"]
    Store["Atomic Persistence (data/store.json)"]
    Fallback["Static / file:// Fallback (localStorage + BroadcastChannel)"]

    Cat --> Cust
    Cat --> POS
    Cust <--> Bridge
    POS <--> Bridge

    Bridge -- "HTTP /api/* + SSE /api/events" --> Server
    Server <--> Store
    Bridge -. "Offline / file:// Auto-Fallback" .-> Fallback
```

### 2.2 Sequence Flow Pemesanan Pelanggan ke Kitchen POS

```mermaid
sequenceDiagram
    participant C as Customer App (index.html)
    participant B as Hybrid Bridge (pos-bridge.js)
    participant S as Node Server (server.cjs)
    participant P as Barista POS (pos.html)

    C->>B: createOrder(cart, outlet, mode, voucher, payment)
    alt Server Online (HTTP/LAN)
        B->>S: POST /api/orders
        S->>S: Validasi stok, hitung poin/stamp, simpan store.json
        S-->>B: 201 Created (order + updated member)
        S-->>P: SSE Broadcast ORDER_CREATED
    else Local file:// atau Static Mode
        B->>B: Simpan ke localStorage & broadcast via BroadcastChannel
        B-->>P: Sync lintas tab instan
    end
    P->>B: updateOrderStatus(orderId, "preparing" -> "ready" -> "complete")
    B-->>C: Live update progress bar, ETA & 4-stage pills di tab Orders
    C->>B: submitRating(orderId, 5, comment)
    B-->>P: Rating 5 bintang tampil di KPI & tiket Kanban POS
```

---

## 3. Struktur Direktori & Inventaris File

Total baris kode inti (9 file utama): **16.350 baris**.

| File / Folder | Baris | Ukuran | Peran & Tanggung Jawab |
| :--- | ---: | ---: | :--- |
| [index.html](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/index.html) | 1.111 | ~62 KB | Markup lengkap aplikasi pelanggan: SVG ikon KOTA Coffee, Desktop Toolbar, iOS Status Bar, 5 Tab Utama, Subpage Promo, 2 Overlay Sheet (`Event` & `Detail`), Floating Mini-Cart, Bottom Dock, dan 6 Modal Drawer. |
| [styles.css](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/styles.css) | 5.858 | ~158 KB | Seluruh sistem desain Liquid Glass, tema Fresh Light & Dark Obsidian, dual-tone menu cards, responsive Desktop/Phone/Mobile, animasi transisi, dan soft scroll-edge `mask-image`. |
| [app.js](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/app.js) | 2.679 | ~113 KB | State management & controller aplikasi pelanggan: navigasi 5 tab, QR URL parser, slider event, search/filter, customizer produk & scaling gelas, cart/merge order, voucher, payment gateway, live tracker, rating, dan gesture drag-to-dismiss. |
| [menu-data.js](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/menu-data.js) | 1.734 | ~66 KB | Sumber data tunggal (`window.GOOD_GIRL_DATA`): 26 item menu, 3 outlet, 3 pickup slots, 4 milk options, 8 add-ons, 3 seasonal events, 5 voucher, 3 rewards store, 7 opsi pembayaran langsung, helper format Rupiah & kalkulator diskon. |
| [pos-bridge.js](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/pos-bridge.js) | 1.985 | ~68 KB | Jembatan sinkronisasi hybrid (`window.GOOD_GIRL_POS` / `window.GGPOSBridge`) antara REST+SSE backend dan `localStorage`+`BroadcastChannel`, isolasi order walk-in vs mobile, generator SVG QR, dan manajemen state lokal. *(Memiliki modifikasi lokal uncommitted)* |
| [pos.html](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/pos.html) | 259 | ~12 KB | Antarmuka Terminal Live Barista POS dengan 4 tab workspace, 6 KPI live ribbon, dan modal inspektor JSON payload. |
| [pos.css](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/pos.css) | 917 | ~26 KB | Styling Liquid Glass untuk POS Barista (mendukung tema Fresh White & Dark Glass tersinkronisasi). |
| [pos.js](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/pos.js) | 658 | ~27 KB | Controller POS: 4-stage Kanban board, Counter Cashier walk-in register, kontrol Stock 86 real-time, analitik penjualan, Wi-Fi QR link, dan simulasi order web. |
| [server.cjs](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/server.cjs) | 1.149 | ~39 KB | Server HTTP + REST API + SSE zero-dependency Node.js (default port `8765`), penyimpanan atomik `data/store.json`, serta serving file statis dengan header cache yang tepat. *(Memiliki modifikasi lokal uncommitted)* |
| [README.md](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/README.md) | 58 | ~6 KB | Ringkasan awal repo (masih merujuk nama lama *GOOD GIRL* & 23 item sebelum remake KOTA COFFEE v4). |
| [assets/](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/assets) | 26 file | ~29 MB | 26 gambar produk PNG transparan RGBA (`800×800`), termasuk 3 aset musiman seri *Cheesecake Berrylicious*. |
| [data/](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/data) | 1 file | ~62 KB | `store.json` — penyimpanan persisten runtime server (orders, stock, member, theme). |
| [tests/](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/tests) | 7 file | ~165 KB | Suite pengujian otomatis parsial (`tier1-features.test.js`, `tier2-boundaries.test.js`, `tier3-integration.test.js`, dan helper `tests/lib/`). *(Untracked / belum di-commit)* |

---

## 4. Aplikasi Pelanggan (`index.html`)

### 4.1 Alur Pengguna Utama (Customer Journey)

```mermaid
flowchart LR
    Home["1. Home (Event Slider, Quick Order, Stamps, Specials)"]
    Event["Event Launch Sheet (Katalog Seri & Klaim Voucher)"]
    Menu["2. Menu (Search, 7 Kategori, 26 Kartu Dual-Tone)"]
    Detail["Product Detail Sheet (Size Zoom, Style, Milk, Add-Ons, Note)"]
    Bag["3. My Bag (Route Timeline, Items, Upsell, Voucher, 7 Payment)"]
    Pay["Payment Gateway Drawer (QRIS / E-Wallet / VA / KOTA Pay)"]
    Orders["4. Orders (Live 4-Stage Tracker, Receipt, Cancel, 5-Star Rating)"]
    Me["5. Me (Member Card, Top-Up, Promo Subpage, Theme, POS Link)"]

    Home --> Event
    Home --> Menu
    Event --> Detail
    Menu --> Detail
    Detail --> Bag
    Bag --> Pay
    Pay --> Orders
    Home --> Me
    Me --> Home
```

### 4.2 Rincian 5 Tab Utama, Subpage & Overlay

1. **Tab 1 — Home (`#screenHome`)**:
   - **Header & Brand**: Ikon cangkir kopi vektor `#kotaCoffeeIcon`, sapaan personal member, status koneksi POS, tombol lonceng notifikasi event (`#homeEventBellBtn`), dan toggle tema cepat.
   - **Hero Event Slider**: Carousel horizontal peluncuran produk musiman dengan pagination dots dan klik langsung menuju `#screenEvent`.
   - **Floating Quick-Order & Points Card**: Pengalih 3 mode pemesanan (`Dine-In`, `Pick Up`, `Delivery`), tampilan tier & poin (`Emerald`), pemilih outlet (`Senopati`, `SCBD`, `Kemang`), nomor meja / slot waktu pickup / input alamat delivery dengan ongkir transparan, serta shortcut `Order Now →` dan `% Vouchers & Rewards`.
   - **Live Active Order Banner**: Muncul otomatis bila pelanggan memiliki pesanan aktif yang sedang diproses, 1-tap ke tracker.
   - **Visual 5-Stamp Track**: Misi koleksi 5 stempel (`Order & Koleksi Stamp!`) untuk membuka 1 minuman Signature gratis.
   - **Spesial Hari Ini & Produk Baru**: Kartu horizontal dengan harga coret (*strikethrough*) promo dan tombol `+` tambah cepat.
   - **Event & Promo Spesial** + **Pesan Lagi (*Order Again*)**: Kartu event musiman & shortcut reorder 1-tap.

2. **Tab 2 — Menu (`#screenMenu`)**:
   - Header ringkas dengan chip outlet & nomor meja aktif.
   - **Search Bar di bagian atas** (`#menuSearchInput`) dengan tombol clear instan.
   - **7 Category Filter Pills** (`All`, `Signature Blends`, `Coffee`, `Non-Coffee & Tea`, `Food & Brunch`, `Pastry & Dessert`, `Merch & Beans`).
   - **Menu Grid**: Kartu membulat (*rounded*) dengan efek dual-tone glow atas/bawah sesuai palet minuman (`--card-top` / `--card-bot`), badge status (termasuk blokir otomatis `SOLD OUT` dari POS Stock 86), dan tombol `+` kompak (`34×34px`) di dalam bingkai kartu.

3. **Tab 3 — My Bag / Checkout (`#screenBag`)**:
   - **Route Timeline Card**: Jalur visual dari Outlet KOTA Coffee menuju Meja Dine-In / Pickup / Alamat Delivery, tombol `Ubah`, dan toggle **Gabung ke Order Aktif** (*Merge Table Order*) bila ada tiket meja berjalan.
   - **Order Box dengan Strip Emerald**: Daftar item keranjang dengan modifikasi lengkap (size, style, milk, add-ons, sugar/ice, note), kontrol qty, dan tombol ubah.
   - **Lengkapi Pesananmu**: Strip upsell horizontal pastry & brunch.
   - **Voucher Trigger** + **Direct Vertical Payment Options**: 7 opsi pembayaran langsung dengan radio selector (`QRIS Instant`, `OVO`, `GoPay`, `DANA`, `ShopeePay`, `BCA VA`, `KOTA Member Pay`).
   - **Ringkasan Harga & Checkout Bar**: Subtotal, ongkir delivery (jika aktif), diskon voucher, biaya layanan gratis, estimasi poin didapat, total bayar, dan tombol **Bayar Sekarang**.

4. **Tab 4 — Orders (`#screenOrders`)**:
   - **Active Order Tracker Card**: Nomor antrean (`#GG-xxx`), mode & meja, status dinamis, ETA, progress bar gradien, 4 tombol tahap interaktif (`Received` → `Preparing` → `Ready` → `Complete`), tombol **Digital Receipt**, link **Open Live POS**, tombol **Cancel Order** (khusus sebelum status `Preparing`), kartu **5-Star Rating** setelah selesai, dan tombol panggil restoran.
   - **Pairing Sheet (`MATCH FOR YOUR BREW?`)**: Carousel pairing dessert/brunch + **Order Receipts & History** untuk reorder cepat atau melihat struk lama.

5. **Tab 5 — Me (`#screenMe`) & Subpage Promo (`#screenPromo`)**:
   - **Emerald Member Card**: Tier badge, progres ke *Obsidian VIP*, saldo **KOTA Member Pay**, dan tombol `+ Top Up Rp100k`.
   - **Portal Vouchers, Stamps & Rewards Store** (membuka `#screenPromo`): Kartu misi 5 stamp, form input kode voucher manual, daftar voucher tersedia, penukaran poin (*Redeem Points Store*), dan spotlight merch/beans.
   - **App Theme Style** (`Fresh` / `Dark`), **Barista Live POS Portal**, dan baris horizontal **Favorite Menu**.

6. **2 Rising Overlay Sheets & 6 Bottom-Drawer Modals**:
   - **Event Launch Sheet (`#screenEvent`)**: Sheet tunggal yang naik dari bawah menampilkan poster seri musiman, cerita seri, lineup cup transparan, tombol klaim voucher 1-tap, dan grid produk seri tersebut.
   - **Product Detail Sheet (`#screenDetail`)**: Sheet tunggal adaptif warna per minuman dengan *live underlying screen* tetap terlihat saat digeser turun (*drag-to-dismiss*), tampilan nutrisi (`kcal` & kafein), chip flavor interaktif, animasi skala cup gelas dinamis (`Small 0.80×` / `Medium 1.0×` / `Large 1.16×`), customizer style/milk/add-ons/sugar/ice/note, serta floating sticky footer `Add to My Bag`.
   - **Floating Mini-Cart Bar (`#floatingMiniCart`)**: Muncul melayang di atas bottom dock saat keranjang terisi di Home/Menu.
   - **6 Modal Drawer (`.glass-drawer`)**: `Payment Gateway`, `Digital Receipt (Visual + POS JSON)`, `Voucher Picker`, `Outlet Selector`, `Table Picker`, dan `Call Restaurant Sheet`.

### 4.3 Sistem NTAG / NFC Tap-to-Order & QR/Barcode Fallback

Sesuai konsep proyek (`NTAG-DORDOR`), aplikasi ini dirancang untuk **pemesanan instan langsung dari meja (*Zero-Friction Table Ordering*)** menggunakan **chip NFC NTAG** sebagai jalur utama, dengan **QR Code / Barcode** sebagai jalur cadangan (*fallback*) bagi perangkat tanpa NFC:

```mermaid
flowchart LR
    Table["Stand Meja Kafe (Chip NFC NTAG + QR/Barcode)"]
    NFC["HP dengan NFC: Tinggal Tap ke Stiker NTAG"]
    QR["HP tanpa NFC: Scan QR Code / Barcode"]
    URL["Deep-Link URL: /?table=07&outlet=senopati"]
    App["Customer App (app.js Auto-Detect)"]
    Ready["Mode Dine-In + Outlet + Meja 07 Terkunci Otomatis"]

    Table --> NFC --> URL
    Table --> QR --> URL
    URL --> App --> Ready
```

- **Jalur Utama — Tap NFC (NTAG213 / NTAG215 / NTAG216)**:
  - Setiap meja dipasangi stiker/table-tent berisi chip **NTAG** yang sudah diisi **NDEF URI Record** mengarah ke URL aplikasi beserta parameter meja & cabang, contoh:
    - Produksi: `https://<domain-kamu>/?table=07&outlet=senopati`
    - Uji Lokal Wi-Fi: `http://<LAN-IP>:8765/?table=07&outlet=senopati`
  - Pelanggan cukup **menempelkan (tap) HP** ke tag NFC tanpa membuka aplikasi kamera atau mengetik URL; OS (iOS / Android) langsung membuka browser ke web KOTA COFFEE dengan konteks meja yang tepat.
- **Jalur Cadangan — QR Code / Barcode Fallback**:
  - Di stand meja yang sama tercetak **QR Code / Barcode** (dapat digenerate langsung dari POS tab **Sales & QR** via `buildQrSvg`) yang menyimpan URL identik dengan NTAG.
  - Pengunjung yang HP-nya belum mendukung NFC atau NFC-nya sedang mati tetap bisa memesan dengan alur dan kecepatan yang sama persis.
- **Perilaku Otomatis di Aplikasi (`app.js`)**:
  - Saat halaman dimuat dengan query `?table=XX&outlet=YY`, aplikasi otomatis menyetel mode pemesanan ke **Dine-In**, memilih cabang outlet (`senopati`, `scbd`, atau `kemang`), dan mengisi nomor meja (`Table XX`) — sehingga pelanggan langsung bisa pilih menu, bayar, dan tiket meja langsung masuk ke **Kitchen Kanban POS** (termasuk dukungan *Merge Order* bila tambah pesanan di meja yang sama).

---

## 5. Terminal Live Barista POS (`pos.html`)

Terdiri dari **6 KPI Live Ribbon** (`Active Queue`, `Ready to Serve`, `Served Today`, `Sold Out 86`, `Avg Rating`, `Today Revenue`) dan **4 Workspace Tabs**:

| Tab | ID Panel | Fungsi Utama |
| :--- | :--- | :--- |
| **1. Kitchen Kanban** | `#panel-kanban` | Papan 4 kolom (`1. Order Received`, `2. Preparing`, `3. Ready to Serve`, `4. Completed`) dengan detail susu/add-on/catatan, badge `MERGED` & `COUNTER POS`, tombol maju tahap, rating bintang, tombol `+ Simulate Web Order`, dan inspektor JSON payload. |
| **2. Counter Cashier** | `#panel-cashier` | Kasir walk-in untuk input pesanan langsung di meja kasir (`Dine-In` / `Takeaway`), pilihan pembayaran (`Cash`, `QRIS Counter`, `EDC Debit`, `GoPay`), lalu kirim tiket langsung ke Kitchen Kanban tanpa menimpa tracker HP pelanggan. |
| **3. Menu & Stock 86** | `#panel-stock` | Saklar 1-klik **In Stock / Sold Out (86)** untuk seluruh 26 menu + tombol `Mark All In Stock`. Perubahan langsung tersiar ke seluruh aplikasi pelanggan secara *real-time*. |
| **4. Sales & QR** | `#panel-sales` | Grafik bar pendapatan per metode pembayaran, peringkat item terlaris (*Top Selling Items*), serta link & QR Wi-Fi (`http://<LAN-IP>:8765/?table=07`) untuk pengujian multi-perangkat di jaringan lokal. |

---

## 6. Katalog Data Lengkap (`menu-data.js`)

### 6.1 Outlet, Pickup Slots, Milk & Add-Ons

**Outlet (3 Cabang):**
| ID | Nama Outlet | Alamat | Jarak | Estimasi | Ongkir Delivery |
| :--- | :--- | :--- | :--- | :--- | ---: |
| `senopati` | Senopati Flagship | Jl. Senopati No. 42, Jakarta | 0.4 km | ~5 min | Rp12.000 |
| `scbd` | SCBD Botanical Bar | Ashta District 8, GF | 1.2 km | ~8 min | Rp15.000 |
| `kemang` | Kemang Garden Lab | Jl. Kemang Raya No. 18 | 2.8 km | ~4 min | Rp18.000 |

- **Pickup Slots**: `Now (~5 min)`, `In 15 min`, `In 30 min`.
- **Milk Options**: `Fresh Dairy` (Gratis), `Organic Soy` (+Rp7.000), `Oatside Oat` (+Rp10.000), `Almond Milk` (+Rp10.000).
- **Add-Ons (8 Opsi)**: `Whipped Cream Crown` (+Rp6.000), `Brown Sugar Boba` (+Rp7.000), `Extra Espresso Shot` (+Rp8.000), `Biscoff Crumble` (+Rp8.000), `Sea Salt Cheese Foam` (+Rp9.000), `Extra Truffle Butter` (+Rp9.000), `Melted Gruyere Add-on` (+Rp10.000), `Extra Uji Matcha Scoop` (+Rp12.000).

### 6.2 Katalog 26 Item Menu (6 Kategori)

| Kategori | Item (`id`) | SKU | Badge | Harga (S / M / L) |
| :--- | :--- | :--- | :--- | :--- |
| **Signature Blends (4)** | Matcha Nitro (`matcha-nitro`) | `SIG-MNT` | Best Seller | Rp36k / Rp42k / Rp49k |
| | Blue Cloud Latte (`blue-cloud-latte`) | `SIG-BCL` | Signature | Rp34k / Rp40k / Rp47k |
| | Yuzu Matcha Fizz (`yuzu-matcha-fizz`) | `SIG-YMF` | Refreshing | Rp33k / Rp38k / Rp45k |
| | Hojicha Oat Cloud (`hojicha-oat-cloud`) | `SIG-HOC` | New | Rp34k / Rp39k / Rp46k |
| **Coffee (6)** | Aren Palm Latte (`aren-palm-latte`) | `COF-ARN` | Top Order | Rp27k / Rp32k / Rp38k |
| | Iced Americano (`iced-americano`) | `COF-AMR` | Classic | Rp24k / Rp28k / Rp33k |
| | Caramel Macchiato (`caramel-macchiato`) | `COF-CRM` | Popular | Rp32k / Rp37k / Rp44k |
| | Biscoff Choco Frappe (`biscoff-choco-frappe`) | `COF-BCF` | New | Rp34k / Rp39k / Rp46k |
| | Vanilla Cinnamon Latte (`vanilla-cinnamon-latte`) | `COF-VCL` | Favorite | Rp30k / Rp35k / Rp42k |
| | Creamy Cheesecake Latte (`creamy-cheesecake-latte`) | `EVT-CCL` | NEW DROP | Rp28k / Rp32k / Rp38k |
| **Non-Coffee & Tea (6)** | Strawberry Matcha (`strawberry-matcha-cloud`) | `NCF-SMC` | Trending | Rp34k / Rp39k / Rp45k |
| | Belgian Dark Choco (`belgian-dark-choco`) | `NCF-BDC` | Rich 70% | Rp32k / Rp37k / Rp44k |
| | Lychee Rose Tea (`lychee-rose-tea`) | `NCF-LRT` | Floral | Rp27k / Rp32k / Rp38k |
| | Thai Milk Tea (`thai-milk-tea`) | `NCF-TMT` | House Brew | Rp25k / Rp29k / Rp35k |
| | Strawberry Cheesecake (`strawberry-cheesecake-frappe`) | `EVT-SCF` | NEW DROP | Rp29k / Rp34k / Rp40k |
| | Blueberry Cheesecake (`blueberry-cheesecake-frappe`) | `EVT-BCF` | NEW DROP | Rp29k / Rp34k / Rp40k |
| **Food & Brunch (3)** | Butter Croissant (`butter-croissant`) | `FOD-CRS` | Fresh Baked | Rp28k / Rp52k / Rp98k |
| | Truffle Egg Brioche (`truffle-egg-brioche`) | `FOD-TEB` | Brunch Hit | Rp54k / Rp68k / Rp102k |
| | Smoked Beef Panini (`smoked-beef-panini`) | `FOD-SBP` | Chef Special | Rp42k / Rp64k / Rp78k |
| **Pastry & Dessert (4)** | Spirulina Cake (`spirulina-cake`) | `PST-SPC` | Pairing Pick | Rp38k / Rp72k / Rp138k |
| | Matcha Mochi (`matcha-mochi`) | `PST-MMC` | Best Seller | Rp28k / Rp78k / Rp148k |
| | Blueberry Tart (`blueberry-tart`) | `PST-BBT` | Artisanal | Rp36k / Rp68k / Rp130k |
| | Yuzu Matcha Roll (`yuzu-matcha-roll`) | `PST-YMR` | Chef Pick | Rp32k / Rp60k / Rp115k |
| **Merch & Beans (3)** | Glass Tumbler (`glass-tumbler`) | `MRC-TMB` | Limited Merch | Rp185k / Rp225k / Rp410k |
| | Uji Matcha Tin (`uji-matcha-tin`) | `MRC-UJI` | First Harvest | Rp165k / Rp245k / Rp440k |
| | House Blend Beans (`espresso-beans-bag`) | `MRC-BNS` | Fresh Roast | Rp135k / Rp245k / Rp450k |

### 6.3 Seasonal Events, Vouchers, Rewards & Pembayaran

- **3 Seasonal Events (`EVENTS`)**:
  1. `berry-cheesecake-series` — *Cheesecake Berrylicious Series* (`27 Nov – 31 Des • Semua Outlet`, voucher `BERRY15`, 4 item seri).
  2. `botanical-nitro-lab` — *Gratis Upsize & 20% Off Signature Nitro* (`Senin – Minggu • Kuota Harian`, voucher `MATCHA20`, 5 item).
  3. `brunch-coffee-bundle` — *Bundle Brunch + Kopi Aren Hemat Rp20rb* (`Setiap Hari • 07:00 – 18:00 WIB`, voucher `FREEPASTRY`, 5 item).
- **5 Kode Voucher (`VOUCHERS`)**:
  - `BERRY15` (15% off maks. Rp20.000, tanpa min. belanja)
  - `MATCHA20` (20% off maks. Rp25.000, min. Rp40.000)
  - `FIRSTBREW` (Potongan Rp15.000, min. Rp35.000)
  - `FREEPASTRY` (Potongan Rp20.000 jika ada item Pastry/Food di keranjang)
  - `GGVIP10` (10% off khusus Emerald Member, tanpa min. belanja)
- **3 Rewards Store (`REWARDS_STORE`)**:
  - `rew-mochi` (`200 pts` → voucher `REWARD-MOCHI` Rp28.000)
  - `rew-americano` (`250 pts` → voucher `REWARD-AMERICANO` Rp30.000)
  - `rew-sig` (`380 pts` → voucher `REWARD-NITRO` Rp45.000)
- **7 Direct Payment Options (`DIRECT_PAY_OPTIONS`)**: `QRIS Instant`, `OVO`, `GoPay / GoPayLater`, `DANA`, `ShopeePay`, `BCA Virtual Account` (Mandiri/BNI VA), dan `KOTA Member Pay` (2× poin + tukar 200 pts = -Rp10.000).

---

## 7. Referensi Backend REST API, SSE & Bridge

### 7.1 Endpoint REST & SSE (`server.cjs`, Default Port `8765`)

| Method | Endpoint | Fungsi |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Status server (`FULLSTACK_SSE`), port, dan LAN URL. |
| `GET` | `/api/state` | Snapshot penuh state kafe (`orders`, `stock`, `member`, `theme`, `lanUrl`). |
| `GET` | `/api/events` | Stream **Server-Sent Events (SSE)** untuk sinkronisasi *real-time* lintas HP & POS. |
| `POST` | `/api/orders` | Membuat pesanan baru (Customer Web atau Walk-in Counter POS), update poin/stamp/saldo member. |
| `POST` | `/api/orders/:id/merge` | Menggabungkan item baru ke tiket meja yang sedang aktif. |
| `PATCH` | `/api/orders/:id/status` | Memperbarui tahap order (`received` / `preparing` / `ready` / `complete` / `cancelled`) termasuk refund saldo KOTA Pay saat dibatalkan. |
| `POST` | `/api/orders/:id/rate` (atau `/rating`) | Menyimpan rating 1–5 bintang & komentar pelanggan. |
| `PATCH` | `/api/stock` | Bulk update stok (`restockAll`, array `items[]`, atau `itemId` tunggal). |
| `PATCH` | `/api/stock/:itemId` | Toggle ketersediaan 1 item menu (Stock 86 / Sold Out). |
| `PATCH` | `/api/member` | Update profil/favorit, top-up saldo wallet, tukar poin reward, atau klaim voucher. |
| `PATCH` | `/api/theme` | Sinkronisasi tema (`light` / `dark`) antar perangkat. |

**Event SSE yang Disiarkan**: `ORDER_CREATED`, `ORDER_MERGED`, `ORDER_UPDATED`, `ORDER_RATED`, `STOCK_UPDATED`, `MEMBER_UPDATED`, `THEME_UPDATED`.

### 7.2 Metode Publik Bridge (`window.GOOD_GIRL_POS` / `window.GGPOSBridge`)
`ready`, `isBackendOnline()`, `getLanUrl()`, `getTheme()`, `setTheme()`, `getSnapshot()`, `getOrders()`, `getActiveOrder()`, `getOrderById()`, `getMember()`, `getStock()` / `getStockMap()`, `isItemAvailable()`, `getStats()`, `createOrder()`, `mergeIntoOrder()`, `updateOrderStatus()`, `submitRating()` / `rateOrder()`, `setItemStock()`, `restockAllItems()`, `updateMember()`, `topUpWallet()`, `redeemRewardPointItem()`, `claimVoucherCode()`, `simulateIncomingOrder()`, `buildQrSvg()`, `subscribe()` / `onUpdate()`.

---

## 8. Sistem Desain, Scroll Physics & Optimasi GPU

### 8.1 Tipografi & Palet Tema
- **Font**: `Bai Jamjuree` (UI utama) & `Oxanium` (angka harga, badge, SKU, kode voucher).
- **Fresh Light Mode (`html[data-theme="light"]`, default)**:
  - Canvas netral-botanical `#eff3f0` → `#eaf0ec` agar kartu putih murni `#ffffff` (border `1px solid rgba(16, 46, 28, 0.11)`) memiliki kontras *figure-ground* yang tajam.
  - Aksen hijau ceremonial matcha (`#1f762e` → `#44aa40`).
- **Dark Obsidian Liquid Glass (`html[data-theme="dark"]`)**:
  - Canvas laut dalam `#030d15` → `#07222e` dengan aksen lime neon `#c9fb46` dan cyan `#6be7ff`.
- **Adaptive Per-Item Theme**: Setiap dari 26 menu memiliki palet warna sendiri di `menu-data.js` (`topBg`, `sheetTop/Mid/Bot`, `glowTop/Bot`, `accent`, `cardTint`) yang otomatis mewarnai kartu dual-tone dan sheet Detail.

### 8.2 Scroll Physics & Penghapusan Hard Clipping (`v4.1`–`v4.2`)
- **Product Detail Sheet**: `.detail-scroll` memakai `position: absolute; inset: 0; padding: 78px 20px 124px;` dengan `.detail-sticky-footer` melayang (`pointer-events: none` di wrapper, `auto` di tombol) dan `mask-image` alpha feather di sisi atas & bawah sehingga kartu kustomisasi meluncur halus tanpa terpotong garis lurus.
- **Bag / Checkout**: `.bag-layout` (`padding-bottom: 0`) → `.bag-content-wrap` (`min-height: 0`) → `.bag-scroll` (`display: block; overflow-y: auto; overflow-x: hidden; padding: 14px 18px 136px;`) dengan soft top & bottom `mask-image`.
- **Home, Menu, Promo, Me, Orders & Carousels**: Seluruh `.scroll-body` menggunakan soft `mask-image` di bawah Dynamic Island / Desktop Toolbar & belakang bottom dock; seluruh carousel horizontal memiliki kompensasi ruang drop-shadow + `scroll-snap-type: x proximity` + `overscroll-behavior-x: contain`.

### 8.3 Guardrail Performa GPU (Apple M4)
- **Nol Animasi `infinite`**: Verifikasi statis memastikan `0` animasi CSS berjalan terus-menerus di latar belakang.
- **Orb Tanpa Blur Raksasa**: Seluruh ambient orb memakai `radial-gradient` murni, menggantikan `filter: blur(60–90px)` yang sebelumnya memicu 99% beban GPU compositor.
- **Isolasi Layer Tersembunyi**: Layar non-aktif memakai `visibility: hidden` dan `backdrop-filter: none`, serta mendukung penuh `@media (prefers-reduced-motion: reduce)`.

---

## 9. Cara Menjalankan Aplikasi

### Mode 1: Lokal Langsung Tanpa Server (Rekomendasi GPU Ringan)
Cukup buka langsung di browser (Safari / Chrome):
- Customer App: [index.html](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/index.html)
- Live Barista POS: [pos.html](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/pos.html)

Sinkronisasi antar tab berjalan otomatis via `localStorage` + `BroadcastChannel` tanpa proses background.

### Mode 2: Full-Stack Multi-Device Wi-Fi (Node.js v18+)
```bash
cd /Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha
node server.cjs
```
- **Customer App**: `http://127.0.0.1:8765/`
- **QR Table Shortcut**: `http://127.0.0.1:8765/?table=07&outlet=senopati`
- **Barista POS**: `http://127.0.0.1:8765/pos.html`
- **Multi-Device HP (Wi-Fi sama)**: Gunakan URL LAN yang tercetak di terminal atau di POS tab **Sales & QR**.

---

## 10. Riwayat Commit & Status Working Tree Saat Ini

### Riwayat Commit Utama (`origin/main`)
| Commit | Ringkasan Perubahan |
| :--- | :--- |
| `a2aade7` *(HEAD)* | `fix(scroll)`: hapus hard guillotine clipping dengan floating overlays, soft `mask-image`, dan carousel tanpa potongan shadow (`styles.css?v=4.2`). |
| `c4a48ba` | `fix(layout)`: buka kunci scroll vertikal Bag/Event/Orders & seragamkan gap antar kartu di 8 layar (`styles.css?v=4.1`). |
| `70d73d9` | `feat`: pemisahan Home & Menu, Event Launch Sheet, 3 menu musiman *Berry Cheesecake*, kartu high-contrast & checkout vertikal. |
| `e8be700` | `feat`: rebrand ikon KOTA Coffee, tata ulang Menu, kartu dual-tone, single-frame Detail sheet & smooth scrollers. |
| `2e15cd7` | `fix`: fallback LAN URL bersih untuk mode lokal `file://`. |
| `23a9051` | `perf`: eliminasi beban GPU 99% (hapus blur besar & animasi `infinite`). |
| `6fd5d1f` | `feat`: Product Detail bottom-up sheet, Floating Mini-Cart bar, dan drag-to-dismiss. |
| `2d11ee6` | `feat`: ekosistem full-stack responsif, 23 aset transparan, dan 4-workspace live SSE POS. |

> [!NOTE]
> **Status Working Tree Lokal (Uncommitted)**:  
> File UI utama (`index.html`, `styles.css`, `app.js`, `menu-data.js`, `pos.html`, `pos.css`, `pos.js`) berada dalam kondisi bersih sesuai commit `a2aade7`. Terdapat perubahan parsial yang **belum di-commit** dari sesi Teamwork sebelumnya yang dibatalkan:
> - Dimodifikasi: [pos-bridge.js](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/pos-bridge.js), [server.cjs](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/server.cjs)
> - Untracked: [tests/](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/tests) (`tier1-features.test.js`, `tier2-boundaries.test.js`, `tier3-integration.test.js`, `tests/lib/`)
> - Catatan: [README.md](file:///Users/Kalais/.gemini/antigravity/scratch/good-girl-matcha/README.md) lama di root repo masih memakai nama lama *GOOD GIRL* & 23 item dan dapat diganti dengan dokumen ini bila diinginkan.
