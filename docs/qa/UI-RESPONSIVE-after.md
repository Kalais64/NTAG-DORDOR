# UI Responsif — After `fix/ui-responsive-prototype` @ `1747f52` (2026-12-02)

**Keputusan: LULUS untuk gerbang Blocker/Major** (Blocker dan Major turun dari 130 menjadi 0; semua keluhan pemilik
selesai). Suite masih merah: 118 dari 160 run gagal karena temuan Minor di bawah, dicatat sebagai bug Minor
untuk frontend. Klaim frontend "sisa target kecil hanya titik carousel dan `special-plus-btn` di 800×1280"
**tidak tepat**: masih ada 9 selector.
Run: `PROTO_ROOT=<worktree agent-a759b91b9fdc4bee1> UI_PORT=8793`, Chromium (UA Android) + WebKit (UA iOS) × 8
viewport. Self-check detektor lulus 48/48. Screenshot: `.../scratchpad/qa-ui/after/<proyek>/<state>.png`.

**Perubahan detektor (e):** usul frontend diterima dengan pengetatan. Kotak elemen < 44 kini diuji ulang dengan
`elementFromPoint` pada grid 5×5 di bujursegi 44×44 (dan 24×24 untuk Major) yang berpusat di elemen.
Semua titik harus mengenai elemen, turunannya, atau `<label>` miliknya. Titik yang direbut tetangga,
terpotong `overflow`, atau jatuh di luar viewport dihitung gagal. Pagar tidak melemah: baseline dengan
detektor baru 2910 Minor (sebelumnya 2912). Self-check baru membuktikan `::after` yang menang hit-test lulus,
sedangkan yang tertutup tetangga atau terpotong tetap gagal.

| Kategori | Baseline Major / Minor | After Major / Minor |
|---|---|---|
| a. scroll horizontal | 0 / 0 | 0 / 0 |
| b. teks keluar wadah | 0 / 0 | 0 / 0 |
| c. chip/tombol >N baris | 100 / 0 | **0** / 0 |
| d. judul patah per kata | 12 / 34 | **0** / 4 |
| e. area sentuh (hit-test) | 18 / 2910 | **0** / 704 |
| f. console error | 0 / 0 | 0 / 0 |
| g. bar navigasi sesak | 0 / 98 | 0 / 62 (toolbar index tidak lagi sesak) |

Sisa masalah (semua Minor, pemilik frontend). A = Android, W = WebKit.

| Halaman | Viewport | Masalah | Selector |
|---|---|---|---|
| index-orders | semua 16 | Bagian bawah area `::after` direbut tombol Receipt | `#stagePillsRow button.stage-pill` |
| index-menu, index-orders | semua 16 | `::after` 44px kalah oleh `.notched-glass-surface`, jadi tap di tepi membuka kartu | `button.notched-add-btn` |
| index-home | semua 16 | Area lonceng tumpang tindih dengan tombol tema (jarak pusat < 44) | `button#homeEventBellBtn` |
| index-bag-filled | 14 | Checkbox 44×25 tanpa perluasan; tepi bawah jatuh ke kartu | `input#mergeOrderCheckbox` |
| index-home | 360–820 | Titik carousel lebar 25 px (aktif 40) | `#homeEventDots button.hero-dot` |
| index-home | A, semua 8 | Area `::after` terpotong oleh wadah scroll; di W lulus | `#homeSpecialsRow button.special-plus-btn` |
| index-home | A360, W360/390/1024 | Tepi area segmen terpotong oleh kartu | `#screenHome button.mode-opt` |
| pos-* (4 tab) | semua kecuali 1366 | Header POS terbungkus 3 baris (dulu 2), efek min 44px | `header.pos-header` |
| pos-stock | 360–430 | Toolbar stok terbungkus 2 baris (tidak berubah) | `#panel-stock div.stock-toolbar` |
| index-home | 360, 1024 | Judul 3 kata di 3 baris | `h2.hero-event-title` |

**Catatan:** perbaikan target sentuh memakai `@media (pointer: coarse)`. Di Playwright, kedua engine
mencocokkannya, tetapi perlu dicek di iPad dan tablet Android asli, termasuk iPad dengan trackpad
(`pointer: fine`, sehingga tampilannya kembali ringkas).
