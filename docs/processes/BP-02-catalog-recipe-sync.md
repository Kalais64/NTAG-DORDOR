# BP-02 Master Catalog & Recipe Synchronization
**Tujuan:** satu menu induk per brand (produk, varian, modifier, resep) tersebar konsisten ke semua outlet, POS offline,
QR menu, dan aggregator; outlet hanya menyesuaikan harga & ketersediaan. **Aktor:** Owner/brand manager, Manager outlet,
Barista. **Pemicu:** menu baru/musiman, perubahan harga, bahan habis. **Fase:** 1 (resep: 2, aggregator: 3).

```mermaid
flowchart LR
  S1[Kategori] --> S2[Produk + varian + harga dasar] --> S3[Grup modifier]
  S2 --> S4[Resep per varian/opsi]:::opt
  S2 --> S5[Override harga/ketersediaan outlet] --> S7[Publikasi CatalogChanged]
  S1 --> S6[Rute kategori ke stasiun]:::opt
  S7 --> P[POS snapshot] & Q[QR menu] & D[Mapping aggregator]:::opt
  S8[Barista tandai habis] --> S7
  classDef opt stroke-dasharray:4
```

| Langkah | Uraian | Modul pemilik |
|---|---|---|
| BP-02.S1 | Kelola kategori (urutan tampil) | core-catalog |
| BP-02.S2 | Kelola produk, varian (ukuran/suhu) dan harga dasar; Fase 1 lewat ekspor → edit → impor CSV (BR-02-13) | core-catalog |
| BP-02.S3 | Kelola grup modifier (susu, add-on, level gula/es) dan opsinya; tautkan ke produk | core-catalog |
| BP-02.S4 | Kelola bahan baku, satuan, resep varian & resep opsi modifier | mod-inventory |
| BP-02.S5 | Override harga & ketersediaan varian per outlet | core-catalog |
| BP-02.S6 | Atur rute kategori/produk → stasiun bar/dapur | mod-kds |
| BP-02.S7 | Publikasi: `CatalogChanged` → POS menarik snapshot berversi; QR menu & mapping aggregator diperbarui | core-catalog, mod-delivery |
| BP-02.S8 | Barista/kasir menandai varian habis/tersedia di outletnya | core-catalog |

## Aturan bisnis
- **BR-02-1** Produk, varian, modifier dibuat di level tenant. Outlet hanya mengubah harga varian dan status `tersedia/habis/disembunyikan`.
- **BR-02-2** Varian = unit yang dijual (mis. "Ice · Large"); produk tanpa pilihan punya satu varian bawaan. Harga Rupiah utuh ≥0.
- **BR-02-3** Grup modifier punya `min_select` ≥0 dan `max_select` ≥1 dengan min ≤ maks (wajib bila min ≥1); opsi punya tambahan harga
  ≥Rp0 dan boleh ditandai default (`is_default`) yang otomatis terpilih di POS/QR. Jumlah opsi default yang aktif per grup ≤ `max_select`;
  opsi yang diarsipkan bukan default. Grup wajib tanpa default tetap meminta pilihan sebelum item masuk keranjang. Add-on berulang
  (mis. 2× extra shot) lewat `qty` per opsi ≤ `max_qty_per_option` grup (default 1, dapat diatur Owner/Manager `catalog.manage` per grup,
  rentang 1–10 dan ≤ `max_select`); jumlah pilihan grup = Σ `qty` opsi per baris item (bukan jumlah minuman). Grup aktif harus dapat
  dipenuhi: opsi aktif × `max_qty_per_option` ≥ `min_select`; grup diarsipkan bila semua opsinya diarsipkan. Tambahan harga opsi ikut
  status kena PB1 produknya. Divalidasi di service dan impor CSV; setiap perubahan grup/opsi/tautan produk menaikkan versi katalog (BR-02-11).
- **BR-02-4** Order menyimpan salinan nama & harga saat dibuat; perubahan harga/nama hanya berlaku untuk order baru dan tercatat di audit.
- **BR-02-5** Produk/varian/opsi yang pernah terjual hanya bisa diarsipkan, tidak dihapus.
- **BR-02-6** Penanda "kena PB1" per produk: default ya, dapat diatur Owner/Manager per produk (tenant). Barang non-makanan/minuman (merchandise) boleh ditandai tidak kena PB1 [S3][S4].
- **BR-02-7** Resep memakai satuan dasar bahan (g/ml/pcs), kuantitas desimal 4 digit. Resep opsi modifier boleh menambah
  (extra shot) atau mengganti bahan (susu oat menggantikan susu segar: baris negatif + baris positif).
- **BR-02-8** Resep berversi dengan tanggal berlaku; pemotongan stok memakai versi yang berlaku saat order lunas.
- **BR-02-9** Produk yang dijual tanpa resep tetap bisa dijual; muncul di laporan "produk tanpa resep" bila MOD_INVENTORY aktif.
- **BR-02-10** Saat menandai "habis", staf memilih masa berlakunya (`outlet_price.sold_out_until`, per outlet per varian): default
  sampai hari usaha ditutup (BP-09) lalu kembali "tersedia", atau sampai diubah manual.
- **BR-02-11** Setiap perubahan katalog menaikkan versi katalog outlet (`catalog_version.version`, integer naik 1 dalam transaksi
  perubahan; baris dibuat lazy oleh core-catalog lewat upsert; perubahan level tenant = satu update untuk semua outlet tenant; hanya
  core-catalog yang menulis). Snapshot POS offline dikunci dengan (`catalog_version.version`, `outlet_tax_settings.version`); POS offline
  memakai snapshot terakhir yang diunduh dan menarik ulang bila salah satu versi naik.
  Order offline dengan harga lama tetap diterima dengan flag `price_mismatch` (harga di order yang berlaku).
- **BR-02-12** Item tanpa rute stasiun masuk ke stasiun bawaan outlet; produk siap jual (mis. botol air) boleh ditandai "tanpa produksi".
- **BR-02-13** Katalog Fase 1 dikelola lewat CSV (aturan sistem): ekspor → edit → impor. Satu baris per varian; impor = upsert dengan kunci
  stabil `variant.sku` (unik per tenant; kosong = varian baru, SKU dibuat sistem). Baris yang tidak ada di file **tidak pernah dihapus**;
  menghilangkan item hanya lewat kolom status `archived`. Ubah harga/nama tercatat di audit dan menaikkan versi katalog (BR-02-11).
  Impor memakai use case yang sama dengan UI katalog nanti; satu file = satu transaksi (semua baris valid atau ditolak dengan daftar galat).
  Dua file (aturan sistem), diimpor modifier dulu: **`modifier.csv`** satu baris per opsi: `group_code`, `group_name`, `min_select`,
  `max_select`, `max_qty_per_option`, `group_sort`, `option_code`, `option_name`, `price_delta`, `is_default` (ya/tidak), `option_sort`, `status` (kunci
  `group_code` + `option_code`; kosong = baru, kode dibuat sistem; nilai grup harus sama di semua barisnya). **`menu.csv`** satu baris per
  varian: `sku`, `category`, `product`, `variant`, `base_price`, `is_default_variant`, `taxable`, `requires_preparation`,
  `modifier_groups` (daftar `group_code` dipisah `|`, sama di semua varian satu produk), `sort_order`, `status`; `group_code` yang tidak
  dikenal menolak file.

## Pengecualian
- Varian ditandai habis saat sudah ada di keranjang → POS memperingatkan; order yang sudah dikirim tidak diubah.
- Aggregator menolak sinkron menu (gambar/harga tidak valid) → mapping berstatus gagal, menu POS tetap berlaku [S8].
- Satuan resep tidak bisa dikonversi ke satuan dasar bahan → resep ditolak disimpan.

## Domain event
`CatalogChanged` (produk/varian/modifier/harga/ketersediaan), `RecipeChanged`.

## Modul opsional nonaktif
MOD_INVENTORY nonaktif → menu resep tersembunyi, tidak ada pemotongan stok. MOD_KDS nonaktif → rute stasiun tidak dipakai.
MOD_TABLE_QR nonaktif → tidak ada QR menu. MOD_DELIVERY nonaktif → tidak ada mapping aggregator.

## Android vs iPad
Sama di keduanya. Snapshot katalog (tanpa gambar resolusi penuh) disimpan di IndexedDB; di iPad hanya aman bila PWA terpasang di Home Screen.
