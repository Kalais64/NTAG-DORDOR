# UI Responsif — Baseline prototipe (2026-12-02)

**Keputusan: GAGAL** (15 kelompok Major halaman×selector, 0 Blocker). Objek: `index.html` (Home, Menu, Bag kosong/terisi, Orders, Me) +
`pos.html` (Kanban, Cashier, Stock, Sales), kode identik `main`. Suite: `tests/sit/ui-responsive/`.
Proyek: Chromium (UA Android) + WebKit (UA iPhone/iPad) × 8 viewport = 16; 10 state × 16 = 160 run, 160 gagal.
Self-check detektor (halaman rusak sintetis harus terdeteksi, halaman bersih harus nol): 32/32 lulus.
Screenshot (`BASE` = `/private/tmp/claude-502/-Users-nazmifahmi-Desktop-NTAG-DORDOR/947d784e-521d-434b-82c4-4cace98651f6/scratchpad/qa-ui/baseline/`):
`<proyek>/<state>.png` + `<state>-scroll-N.png` (layar memakai wadah scroll internal, jadi full-page = 1 layar).

| Kategori | Major | Minor | Catatan |
|---|---|---|---|
| a. scroll horizontal | 0 | 0 | — |
| b. teks keluar wadah | 0 | 0 | truncation `ellipsis` dianggap disengaja |
| c. chip/tombol >N baris | 100 | 0 | chip/tab/teks ≤20 huruf maks 1 baris, tombol lain 2 |
| d. judul patah per kata | 12 | 34 | Minor = 3 kata di 3 baris |
| e. target sentuh | 18 | 2912 | Major <24px (WCAG 2.5.8), Minor <44px; 46 selector |
| f. console error | 0 | 0 | — |
| g. bar navigasi sesak (tambahan) | 0 | 98 | untuk keluhan "navbar sesak" |

A = android, W = ios (WebKit); viewport ditulis lebar×tinggi.

| Halaman | Viewport | Masalah | Tingkat | Selector | Screenshot |
|---|---|---|---|---|---|
| index-home | 768, 800, 820 (A+W) | Chip "NEW LAUNCH"/"SIGNATURE EVENT"/"MORNING BUNDLE" 2 baris | Major | `#homeEventCarousel span.hero-event-pill` | `android-768x1024/index-home.png` |
| index-home | 768, 800, 820 | CTA pil terlipat jadi bulat, 3–4 baris ("Lihat Seri Baru →") | Major | `#homeEventCarousel span.hero-event-cta` | `ios-768x1024/index-home.png` |
| index-home | 768, 800, 820 | Judul hero patah per kata, s/d 5 baris ("Gratis Upsize & 20% Off…") | Major | `#homeEventCarousel h2.hero-event-title` | `android-768x1024/index-home.png` |
| index-home | 768, 800, 820 | Chip harga "Mulai Rp28rb" 2 baris | Major | `#homeEventCarousel span.hero-event-price` | `android-768x1024/index-home.png` |
| index-home | 360, 390, 430 | Titik carousel 22×7 px (<24) | Major | `#homeEventDots button.hero-dot` | `android-360x740/index-home.png` |
| pos-* (4 tab) | 360, 390 | Label status "LIVE FULL-STACK SSE • …" 2 baris | Major | `span#posConnText` | `android-360x740/pos-kanban.png` |
| index-bag (kosong/terisi) | 768 | Badge "2× PTS" 2 baris | Major | `#bagDirectPayList span.dp-badge` | `ios-768x1024/index-bag-empty.png` |
| index-* (semua tab) | 768, 800, 820 | Toolbar 86–89% lebar layar, isi 97%; tab 51×25 px | Minor | `header.desktop-toolbar`, `button.toolbar-tab` | `android-768x1024/index-menu.png` |
| pos-* (4 tab) | semua kecuali 1366 | Header POS terbungkus 2–3 baris rata kiri | Minor | `header.pos-header` | `android-768x1024/pos-kanban.png` |
| index-home | 360, 768–1024 | Judul 3 kata jadi 3 baris | Minor | `#homeEventCarousel h2.hero-event-title` | `ios-360x740/index-home.png` |
| index-bag | 360, 768–820 | "GoPay / GoPayLater POPULAR" 3 baris | Minor | `#bagDirectPayList span.dp-title-line` | `android-820x1180/index-bag-filled.png` |
| pos-stock | 360, 390, 430 | Toolbar stok terbungkus 2 baris | Minor | `#panel-stock div.stock-toolbar` | `android-390x844/pos-stock.png` |
| semua | semua | Target <44px: tab POS 115×29, tombol POS 33px, select kasir 40px, qty 26×26 | Minor | `button.pos-tab-btn`, `select#regMode`, `button.qty-btn` | `android-1024x1366/pos-cashier.png` |

**Dugaan akar masalah (untuk frontend):** di 681–1023px, `styles.css` (`@media (min-width: 681px)`, ±L5767)
memaksa `.hero-event-carousel` jadi 3 kolom, sehingga tiap kartu hanya ±220px. Di 1024 dan 1366 masalah hero hilang.
1366×1024 hanya kena target sentuh.

**Bug lain:** di branch `chore/ai-team-planning`, `node server.js` gagal (`require is not defined`) karena root
`package.json` memakai `"type": "module"`. Tingkat Minor, pemilik devops. Suite menjalankan server lewat
`serve-prototype.ts` dan tidak mengubah `server.js`.

**Belum teruji:** Safari/Chrome asli (WebKit Playwright ≠ Safari iPadOS), safe-area/notch, keyboard virtual,
orientasi berputar, tema gelap, Phone View, sheet detail/event, dan dock yang menutupi konten (dinilai manual).
