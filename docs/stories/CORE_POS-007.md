# CORE_POS-007 — Modifier di keranjang POS + harga order dihitung server
**Modul:** CORE_POS (+ baca facade `CoreCatalog.resolveModifiers`, `currentVersion`) · **BP:** BP-02.S7, BP-04.S1, S4–S6; BR-02-3/4/11, BR-04-2/3/10/12 · **Backlog:** F1-POS-1 (P1) · **Estimasi:** 1 hari agen (setelah CORE_CATALOG-004 merge) · **Status:** Ready (BE dan FE terblokir CORE_CATALOG-004: kontrak `ModifierSelectionSchema`/validate/initial + facade)
**Dependensi:** **CORE_CATALOG-004 wajib merge lebih dulu**: `CoreCatalog.resolveModifiers`, `validateModifierSelection`, `initialModifierSelection`, `GET /pos/catalog` `modifierGroups`, dan galat `MODIFIER_SELECTION_INVALID` belum ada di kode (dicek 14 Des; dari CORE_CATALOG-003 baru `catalog-version.ts`) · CORE_CATALOG-003 (`catalog_version`), CORE_POS-001/002/003 · **Dibutuhkan oleh:** CORE_POS-008, G1-10, F1-KDS, F1-OFF
**Konteks (≤5):** `CLAUDE.md`, `BP-04`, `ERD.md` §4, `CORE_CATALOG-004.md`, `CORE_POS-003.md`.

**User story:** Sebagai kasir, saat menambah minuman berkustom saya memilih varian dan modifier di satu sheet dengan opsi
bawaan terpilih serta galat per grup sebelum masuk keranjang, agar pesanan cepat, harga dihitung ulang server secara akurat,
dan rincian pilihan tampil di nota.

## Aturan
- **Sheet pilih varian & modifier (FE):** produk 1 varian + 0 grup modifier langsung masuk keranjang (menjaga alur A ≤5 ketuk,
  `FEATURES.md` §1). Produk >1 varian **atau** ≥1 grup modifier membuka sheet: varian default + `initialModifierSelection`
  menandai opsi default aktif (`qty: 1`). Validasi memakai `validateModifierSelection(groups, sel)` (`packages/contracts`);
  galat tampil **per grup** sebelum masuk keranjang. Kontrol: radio (`maxSelect = 1`), checkbox/chip (`maxSelect > 1,
  maxQtyPerOption = 1`), stepper `− / qty / +` (`maxQtyPerOption > 1`). Harga per unit = `variant.price + Σ(priceDelta × qty)`
  tampil lokal <100 ms.
- **Keranjang & edit (FE):** identitas baris memakai `lineKey` kanonik `(variantId, sorted optionId:qty)`: kombinasi sama
  digabung (`qty + 1`), berbeda jadi baris terpisah. Ketuk baris keranjang membuka edit dengan
  `initialModifierSelection(groups, saved)` (tidak ditimpa default katalog, CORE_CATALOG-004 AC2). Migrasi Dexie: baris lama
  tanpa `modifiers` dibaca sebagai `[]`.
- **Hitung ulang server (BE):** `POST /pos/orders` memperluas `lines[]` dengan `modifiers?: ModifierSelectionSchema` (default
  `[]`). Body berisi `unitPrice`, `priceDelta`, atau `modifiersTotal` → 400 `VALIDATION` (strict). Urutan sebelum tulisan
  pertama: izin → shift `open` → `variantsForSale` (422 `VARIANT_NOT_FOUND`) → `CoreCatalog.resolveModifiers(tx, lines)` (isu
  > 0 → 422 `MODIFIER_SELECTION_INVALID { issues }`) → pajak & metode tunai → `computeOrderTotals` + `applyCashRounding`
  dengan harga unit efektif `variant.price + modifiersTotal`. Tambahan harga opsi ikut `product.taxable` (BR-02-3).
- **Tolak harga basi (online):** `GET /pos/catalog` menambah `catalogVersion` (int ≥1, dari `CoreCatalog.currentVersion`,
  default 1). `POST /pos/orders` menerima `expectedTotal?: RupiahCodec` (pratinjau klien, **hanya guard kesegaran**, bukan
  sumber harga). Bila diisi dan `expectedTotal !== payable` → tolak **409 `PRICE_CHANGED { payable, catalogVersion,
  taxSettingsVersion }`** sebelum `INSUFFICIENT_TENDER`, tanpa menulis order/idempotensi. FE otomatis refetch `GET /pos/catalog`,
  memperbarui harga keranjang/menandai item berubah, dan meminta konfirmasi ulang. **FE wajib membuat `Idempotency-Key` baru
  setelah 409** (aturan FE: body berubah → kunci baru, satu kunci = satu body yang dikonfirmasi kasir); sama untuk retry dengan
  `discountOverrideToken` baru (CORE_POS-008). 409 me-rollback seluruh transaksi sehingga kunci lama tidak punya rekaman
  idempotensi (tidak ada 422 di jalur ini; test tidak mengharapkannya). Tanpa `expectedTotal`, perilaku E1 tetap. Order offline (F1-OFF) tetap ikut ADR-003 (diterima + `price_mismatch`).
- **Snapshot permanen & idempotensi:** `pos.order_line` menyimpan `unit_price` (varian), `modifiers_total` (total modifier per
  unit), `gross_amount = (unit_price + modifiers_total) × qty`; `pos.order_line_modifier` menyimpan salinan
  `group_name_snapshot`, `option_name_snapshot`, `price_delta`, `qty` (append-only, `app` SELECT/INSERT saja, FK komposit 3
  kolom ke `order_line`). Ubah/arsip opsi tidak mengubah nota lama (BR-02-4). `Idempotency-Key` UUIDv7 tetap: body sama → 201
  replay + `Idempotent-Replayed: true`; modifier beda dengan kunci sama → 422 `IDEMPOTENCY_KEY_REUSED`.
- **Nota, event, perangkat & modul:** respons `order.lines[]` menambah `modifiersTotal` + `modifiers[]`; keranjang & layar
  nota sukses menampilkan tiap modifier + harga (`+Rp0` cukup nama). `OrderSubmitted@1` menambah `modifiers?` opsional per
  baris (kompatibel v1, untuk KDS/Inventory). Android Chrome & iPad Safari identik (gulir aman, target ketuk ≥44 px); tanpa
  modul opsional (KDS/QR nonaktif tetap normal); saat offline, sheet/validasi tetap berjalan lokal dari katalog tersimpan &
  tombol Bayar nonaktif hingga F1-OFF.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** A·SNP·K1 (exclude, PB1 10%, SC 5%, bulatkan 500) + shift open, Latte Large Rp38.000 (`taxable`), Oat +Rp8.000, Extra Shot +Rp6.000 (`maxQtyPerOption` 2) **When** `POST /pos/orders` 2× Latte Large + `[Oat ×1, Extra Shot ×2]`, `expectedTotal: 133500`, `tendered: 150000` **Then** 201, `unitPrice` 38.000, `modifiersTotal` 20.000, `gross` 116.000, SC 5.800, PB1 12.180, `rounding` −480, `grandTotal` 133.500, `change` 16.500; 2 baris `order_line_modifier` tersimpan; `OrderSubmitted@1` memuat `modifiers`. Pada B·SNP (include, PB1 10%, SC 0%) dan item `taxable=false` + modifier → tambahan opsi ikut `taxable` produknya. Setelah Oat diubah ke +Rp10.000 & diarsipkan → snapshot order lama tetap `+Rp8.000` | `create-order-modifiers.pricing`, `create-order-modifiers.snapshot` |
| AC2 | **Given** `POST /pos/orders` **When** grup wajib Susu kosong, opsi arsip, atau qty > `maxQtyPerOption` **Then** 422 `MODIFIER_SELECTION_INVALID { issues }` tanpa tulisan; body berisi `priceDelta`/`unitPrice` → 400 `VALIDATION`. **When** harga varian/opsi atau setelan pajak berubah sehingga `expectedTotal !== payable` (walau `tendered` cukup) **Then** 409 `PRICE_CHANGED { payable, catalogVersion, taxSettingsVersion }`, tanpa order/idempotensi. **When** request sah dikirim ulang dengan `Idempotency-Key` sama → 201 `Idempotent-Replayed: true` (1 order, 1 set modifier); kunci sama dengan modifier beda → 422 `IDEMPOTENCY_KEY_REUSED` | `create-order-modifiers.rejections`, `create-order-modifiers.stale-price`, `create-order-modifiers.idempotency` |
| AC3 | **Isolasi tenant & RLS.** **Given** perangkat A·SNP **When** mengirim `optionId` tenant B **Then** 422 `MODIFIER_SELECTION_INVALID` beralasan `OPTION_UNAVAILABLE` (tanpa bocor nama/harga B); `withTenant(B)` membaca `pos.order_line_modifier` A → 0 baris; `app` UPDATE/DELETE `pos.order_line_modifier` → ditolak | `create-order-modifiers.tenant-isolation` |
| AC4 | **Given** layar kasir (MSW) **When** ketuk item 1 varian tanpa modifier → langsung masuk keranjang; ketuk Latte → sheet terbuka dengan Fresh Milk terpilih default; grup wajib tanpa default tampilkan galat per grup & nonaktifkan "Tambah"; Extra Shot 2× perbarui harga tombol <100 ms; Latte+Oat dan Latte+Fresh jadi 2 baris terpisah; edit baris pertahankan pilihan tersimpan; 409 `PRICE_CHANGED` refetch katalog + pesan pembaruan + kirim ulang dengan `Idempotency-Key` baru (bukan kunci lama); nota sukses tampilkan rincian modifier; saat offline sheet tetap jalan & Bayar nonaktif | `cashier.modifier-sheet`, `cashier.stale-price-refresh` |
| AC5 | **Given** Chrome Android & Safari iPad terhadap API nyata **When** kasir menambah Latte + Oat + 2× Extra Shot, mengedit jumlah, dan membayar tunai **Then** lulus di `Galaxy Tab S4 landscape` dan `iPad (gen 7) landscape`; target ketuk ≥44 px; nota tampilkan modifier & total benar | `e2e/pos-order-modifiers.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/{catalog,pos,common}/`)
| Bagian | Bentuk (Zod) |
|---|---|
| `GET /pos/catalog` (perluasan) | `PosCatalogResponseSchema` += `catalogVersion: z.int().positive()` (respons strip, klien lama aman) |
| `POST /pos/orders` (request strict) | `lines[i]` += `modifiers: ModifierSelectionSchema.optional()` · root += `expectedTotal: RupiahCodec.optional()` |
| `POST /pos/orders` (respons) | `OrderLineSchema` += `modifiersTotal: RupiahCodec`, `modifiers: [{ optionId: uuid, groupName, optionName, priceDelta: RupiahCodec, qty: int 1–10 }]` |
| Galat (`common/http.ts`) | `ERROR_STATUS.PRICE_CHANGED = 409` · `err('PRICE_CHANGED', z.object({ payable: RupiahCodec, catalogVersion: z.int().positive(), taxSettingsVersion: z.int().positive() }))` (+ `MODIFIER_SELECTION_INVALID = 422` CORE_CATALOG-004) |
| Event `OrderSubmitted@1` (opsional) | `lines[i]` += `modifiers?: [{ optionId, groupName, optionName, qty }]` |
| Facade `CoreCatalog` | `currentVersion(tx, outletId) → number` (baris `catalog_version`, default `1`) + `resolveModifiers` (CORE_CATALOG-004) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.order_line_modifier (migrasi baru, RLS + FORCE, `app` SELECT/INSERT saja, FK komposit `(tenant_id, outlet_id, order_line_id)` → `pos.order_line`; tambah `UNIQUE(tenant_id, outlet_id, id)` di `pos.order_line`) | tulis (insert saja) | outlet |
| pos.order, pos.order_line (`modifiers_total`, `gross_amount`), pos.payment · platform.idempotency_record, outbox_event | tulis | outlet / tenant |
| catalog.variant, modifier_group, modifier_option, product_modifier_group, catalog_version (facade `CoreCatalog`) | baca | tenant / outlet |

## Pembagian tugas
Seri dengan CORE_POS-008: BE/FE POS-008 mulai setelah PR POS-007 yang sama merge (base chore). BE CORE_IAM-012 boleh paralel dengan BE POS-007.

| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±230 non-test) | Migrasi `pos.order_line_modifier` + `UNIQUE` `order_line` + RLS/GRANT (±65), kontrak + `PRICE_CHANGED` + `OrderSubmitted@1` (±45), `CoreCatalog.currentVersion` (±20), integrasi `resolveModifiers` + `expectedTotal` + insert modifier di `CreateCashOrder` & `GET /pos/catalog` (±100), test AC1–3 | `apps/api/drizzle/`, `packages/contracts/src/{catalog,pos,common}/`, `apps/api/src/modules/core-catalog/`, `apps/api/src/modules/core-pos/` |
| FE · PR 2 (±280 non-test) | Sheet varian & modifier (radio/checkbox/stepper, default, galat per grup, edit), `lineKey` kanonik + migrasi Dexie, kirim `modifiers` & `expectedTotal`, tangani 409 `PRICE_CHANGED` & 422 `MODIFIER_SELECTION_INVALID`, tampil di keranjang & nota, MSW, test AC4 & E2E AC5 | `apps/staff/src/features/order/`, `apps/staff/mocks/`, `apps/staff/e2e/` |
| QA · DevOps | QA: manipulasi `optionId` lintas tenant, `priceDelta` di body, race harga saat bayar (`tests/security/`) · DevOps: — | `tests/security/` |

**Riset pesaing & dasar.** Moka menampilkan jendela pengaturan item (varian, modifier, qty) dan mencetak modifier di bawah item
pada struk ([Moka Help Center](https://help.mokapos.com/materi-8-menggunakan-aplikasi-moka)); Majoo membatasi jumlah ekstra
per grup ([Majoo Produk Ekstra](https://majoo.id/panduan-pengguna/detail/256)); ESB & Pawoon memakai grup modifier/opsi
tambahan bertaut produk yang otomatis tampil saat item dipilih
([ESB Master Menu](https://www.esb.id/en/inspirasi/cara-menyiapkan-master-menu),
[Pawoon Fitur Produk](https://www.pawoon-helpcenter.com/id/fitur-produk)). Default modifier & validasi per grup selaras
CORE_CATALOG-003/004.

**Di luar scope:** catatan bebas item (P5), diskon (CORE_POS-008), cetak struk printer (G1-10), sinkron offline &
`price_mismatch` (F1-OFF), opsi habis per outlet.
