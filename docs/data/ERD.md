# ERD Konseptual — Seduhin (semua modul, Fase 1–3)
_2026-12-02 · business-analyst · proses: `docs/processes/` · traceability: `ERD-traceability.md`. Skema fisik, indeks, dan
policy RLS diturunkan backend-engineer. Atribut detail ditulis just-in-time; saat ini slice E1 + sebagian G1 + CORE_IAM-002/003 (§4, rev. 2026-12-04,
dicocokkan dengan migrasi `apps/api/drizzle/0000–0006`) + Fase 1 gelombang 1 (PLATFORM-005..011, CORE_IAM-004, CORE_POS-004; rev. 2026-12-05;
`iam.auth_session` PLATFORM-005 bermigrasi `0007–0008`) + amandemen ADR-003/004 (DoR F1-OFF & G1-10) dan Fase 1 gelombang 2 (CORE_IAM-005..009, CORE_POS-005/006,
CORE_SHIFT-002, CORE_CATALOG-002, PLATFORM-012, amandemen CORE_IAM-002 registry izin; rev. 2026-12-08, belum bermigrasi) + CORE_POS-007/008, CORE_IAM-011/012 (rev. 2026-12-15, belum bermigrasi) + CORE_POS-009..014 (rev. 2026-12-16, belum bermigrasi). Selisih migrasi ↔ ERD yang diketahui: `pos.outlet_payment_method.code` (ditambah CORE_POS-004). Semua setelan kebijakan: §5._

## 1. Konvensi
- **Level:** `platform` (lintas tenant) · `tenant` (= brand, kolom `tenant_id`) · `outlet` (`tenant_id` + `outlet_id`).
- Setiap entitas bisnis: `id` UUIDv7, `tenant_id`, `created_at`, `updated_at`; entitas level outlet menambah `outlet_id`.
  `id` dibuat aplikasi; fungsi SQL yang menulis baris (mis. `platform.provision_tenant`) memakai `platform.uuid_v7()` (PG16 belum punya
  `uuidv7()`; `EXECUTE` hanya `sys_fn`).
  Hanya tiga tabel tanpa `tenant_id` (allowlist PLATFORM-001): `platform.tenant`, `platform.platform_setting`, `platform.account`.
  Semua tabel lain di schema `platform` (termasuk `subscription`, `outlet_module`, `user_tenant_membership`, `pairing_code`) punya `tenant_id`.
- **Relasi dalam satu modul** = foreign key **yang menyertakan cakupan** (aturan data): anak level outlet menunjuk induk lewat FK komposit
  3 kolom `(tenant_id, outlet_id, <induk>_id)` ke `UNIQUE(tenant_id, outlet_id, id)` induk, sehingga anak tidak bisa menunjuk induk di
  outlet/tenant lain walau ID-nya diketahui (`order_line`/`payment` → `order`, `payment` → `outlet_payment_method`, `shift` → `business_day`);
  anak level tenant memakai `(tenant_id, <induk>_id)` ke `UNIQUE(tenant_id, id)` (`product` → `category`, `role_permission` → `role`).
  **Relasi lintas modul** = hanya simpan ID (tanpa FK, tanpa join); integritas dijaga
  lewat facade pemilik saat menulis dan event saat data sumber berubah. Laporan lintas modul lewat view `reporting.*` milik modul sumber.
- Tipe logis: `Rupiah` = bigint rupiah utuh · `Qty` = desimal (14,4) · `UnitCost` = desimal (18,4) rupiah per satuan dasar
  (hanya biaya rata-rata/harga satuan bahan; hasil qty × UnitCost selalu dibulatkan ke `Rupiah`) · `Bp` = integer basis poin
  (1000 = 10%) · `Waktu` = timestamptz UTC.
- Unik yang memuat kolom boleh kosong (mis. `outlet_id` kosong = semua outlet) memakai `NULLS NOT DISTINCT`.
- Entitas transaksi & ledger (`order*`, `payment`, `refund*`, `shift`, `cash_movement`, `stock_movement`, `point_ledger`,
  `journal_*`, `audit_log`) tidak pernah dihapus: role `app` tidak diberi hak DELETE; koreksi lewat status atau baris pembalik.
- `[F2]`/`[F3]` = dibangun Fase 2/3; skema dirancang sekarang agar tidak dibongkar.

## 2. Ringkasan lintas modul
| Schema (modul) | Entitas | Jml | Fase |
|---|---|---|---|
| `platform` (lapisan platform) | tenant, subscription, platform_setting, account, account_login_grant, user_tenant_membership, pairing_code, outlet_module, outbox_event, processed_event, idempotency_record, audit_log | 12 | 1 |
| `iam` (core-iam) | outlet, user, role, role_permission, role_default_grant, user_outlet_role, auth_session, pin_device_throttle, pin_override_grant | 9 | 1 |
| `device` (core-device) | device, outlet_device_settings, printer, print_route, print_job | 5 | 1 |
| `catalog` (core-catalog) | category, product, variant, modifier_group, modifier_option, product_modifier_group, outlet_price, catalog_version, price_snapshot | 9 | 1 |
| `pos` (core-pos) | outlet_tax_settings, tax_settings_history, outlet_pos_settings, outlet_payment_method, payment_credential, receipt_counter, order, order_line, order_line_modifier, order_discount, payment, payment_webhook_event, refund, refund_line | 14 | 1 |
| `shift` (core-shift) | outlet_shift_settings, business_day, shift, cash_movement | 4 | 1 |
| `report` (core-report) | daily_outlet_summary, daily_item_sales | 2 | 1 |
| `table_qr` (mod-table-qr) | area, dining_table, table_session, table_session_table | 4 | 1 |
| `kds` (mod-kds) | station, station_route, kds_ticket, kds_ticket_item | 4 | 1 |
| `inventory` (mod-inventory) | ingredient, unit_conversion, recipe, recipe_line, stock_balance, stock_movement, production_batch, waste_record, stock_transfer, stock_transfer_line, stock_count, stock_count_line | 12 | 2 |
| `procurement` (mod-procurement) | supplier, supplier_item, purchase_request, purchase_request_line, purchase_order, purchase_order_line, goods_receipt, goods_receipt_line, supplier_bill, supplier_payment | 10 | 2 |
| `crm` (mod-crm) | customer, loyalty_program, membership_tier, point_ledger, reward, promotion, voucher, promotion_redemption | 8 | 2 |
| `delivery` (mod-delivery) | aggregator_connection, aggregator_menu_mapping, aggregator_order | 3 | 3 |
| `accounting` (mod-accounting) | gl_account, posting_rule, fiscal_period, journal_entry, journal_line, expense | 6 | 3 |
| **Total** | | **102** | |

```mermaid
flowchart LR
  PLT[platform: tenant, outlet_module] --- IAM[iam: outlet, user]
  IAM -. outlet_id, user_id .-> POS[pos: order, payment] & SH[shift] & DEV[device] & CAT[catalog.outlet_price]
  CAT -. variant_id, modifier_option_id .-> POS & INV[inventory.recipe] & DLV[delivery.mapping]
  DEV -. device_id .-> POS & SH
  SH -. shift_id .-> POS
  POS -. order_id, order_line_id .-> KDS[kds.ticket] & INV & CRM[crm.ledger] & DLV & ACC[accounting.journal] & REP[report]
  TQ[table_qr.table_session] -. table_session_id .-> POS
  CRM -. customer_id, promotion_id, voucher_id .-> POS
  CAT -. category_id, product_id .-> KDS
  INV -. ingredient_id .-> PRC[procurement] 
  PRC -. goods_receipt_id .-> INV
```
Panah putus-putus = entitas tujuan menyimpan ID milik modul asal (tanpa FK). Modul inti tidak menyimpan ID modul opsional kecuali
kolom referensi netral yang boleh kosong (`order.table_session_id`, `order.customer_id`, `order_discount.source_id`, `print_route.route_key`);
kolom itu hanya diisi lewat facade inti (`CorePos.createOrder`, `attachCustomer`, `applyDiscount`) yang dipanggil modul opsional.
Modul tidak pernah menulis langsung ke schema modul lain: tulisan lintas modul hanya lewat facade pemilik **dalam transaksi yang sama**,
searah tepi "butuh aktif" matrix (`docs/processes/README.md`). Satu-satunya antar modul opsional: `Inventory.receiveStock(tx)` dari
procurement, sehingga `goods_receipt` `posted` dan `stock_movement` `receipt`/`return` (menyimpan `goods_receipt_id`) tercatat atomik.

## 3. Per modul (relasi, level, siklus status)

### platform
```mermaid
erDiagram
  TENANT ||--|{ SUBSCRIPTION : "riwayat langganan"
  ACCOUNT ||--o{ USER_TENANT_MEMBERSHIP : ""
  ACCOUNT ||--o{ ACCOUNT_LOGIN_GRANT : "challenge / tiket sekali pakai"
  TENANT ||--o{ USER_TENANT_MEMBERSHIP : ""
  TENANT ||--o{ PAIRING_CODE : "per outlet (outlet_id)"
  TENANT ||--o{ OUTLET_MODULE : "modul per outlet (outlet_id)"
  OUTBOX_EVENT ||--o{ PROCESSED_EVENT : "diproses handler"
  TENANT ||--o{ IDEMPOTENCY_RECORD : ""
  TENANT ||--o{ AUDIT_LOG : ""
  PLATFORM_SETTING { text key }
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| tenant | platform | `trial → active ⇄ suspended → closed`; kode unik global hanya sebagai label, tidak pernah memberi akses |
| subscription | tenant | `trial → active → past_due → cancelled`; satu aktif per tenant; menyimpan kuota outlet (`outlet_quota`); punya `tenant_id` |
| platform_setting | platform | satu baris per kunci (§5); hanya admin Seduhin yang mengubah, teraudit; tanpa `tenant_id`, dibaca semua tenant |
| account | platform | identitas login global; `active ⇄ disabled`; email unik global; tanpa `tenant_id`; role `app` tidak punya SELECT/tulis, diakses lewat fungsi SECURITY DEFINER. Login: `normal → locked` (`login_locked_until`, lepas otomatis atau dibuka reset operator CORE_IAM-008; CORE_IAM-005); hitungan gagal dinaikkan pesimis saat hash keluar (ADR-002 Adendum 3 butir 5b). Kata sandi: `must_change_password` true (sementara, PLATFORM-004/CORE_IAM-008) → false hanya lewat ganti kata sandi (CORE_IAM-006); setiap ganti/reset menaikkan `token_version` (sesi backoffice lama ditolak saat refresh) |
| account_login_grant | platform | bukti langkah login sekali pakai (ADR-002 Adendum 3 butir 5): `kind` `challenge` (60 dtk, dari `account_login_lookup`) atau `ticket` (5 mnt sejak login, dari `account_login_record(…, true)`; tiket pengganti dari `account_ticket_redeem` (422 ganti sandi wajib) **mewarisi `expires_at` tiket asal**, rantai tidak memperpanjang batas); `issued → consumed` (`consumed_at`, atomik, sekali) · `issued → expired` (waktu, tidak ditulis); tanpa `tenant_id` (allowlist K11 seperti account); `app` tanpa GRANT, hanya fungsi `sys_fn`; reset sandi operator mengonsumsi semua grant akun itu (CORE_IAM-008); dihapus job PLATFORM-012 1 hari setelah `expires_at` |
| user_tenant_membership | tenant | `invited → active → revoked`; unik (account, tenant); menunjuk `iam.user` tenant itu; dibaca lintas tenant saat login lewat fungsi teraudit |
| pairing_code | outlet | `issued → used / expired`; sekali pakai, masa berlaku & batas percobaan dari `platform_setting`, disimpan sebagai hash; ditebus lewat fungsi teraudit (perangkat belum punya konteks tenant) |
| outlet_module | outlet | `enabled` true/false + `config` setelan modul tervalidasi skema per modul (MOD_TABLE_QR, §5); unik (outlet, modul); punya `tenant_id`. Baris hanya untuk modul opsional: tanpa baris = nonaktif, modul inti selalu aktif tanpa baris; tidak pernah dihapus. Diubah hanya oleh platform (BP-01.S4, CLI PLATFORM-010), dicek terhadap matrix di `packages/contracts` (satu sumber; PLATFORM-009): aktifkan ditolak bila tujuan tepi keras belum aktif, nonaktifkan ditolak selama turunan aktif (BR-01-3); setiap perubahan diaudit dan memancarkan outbox `OutletModuleEnabled` / `OutletModuleDisabled` dalam transaksi yang sama |
| outbox_event | tenant | `pending → published`; `seq` bigint unik diisi relay saat publish = kursor SSE `?since=<seq>`; `id` UUIDv7 = kunci idempotensi handler (`processed_event`) |
| processed_event | tenant | unik (event_id, handler); ditulis sekali, dalam transaksi handler; `outcome` `done` / `skipped_module_inactive` (modul opsional nonaktif saat event diproses; tidak diproses ulang saat modul diaktifkan, BR-01-4) |
| idempotency_record | tenant | `in_progress → completed`; unik (tenant_id, key); simpan 30 hari (aturan sistem) |
| audit_log | tenant (+outlet) | append-only; simpan ≥10 tahun. Baris tanpa tenant memakai sentinel UUID nol, hanya ditulis fungsi `sys_fn` untuk action terdaftar; `app` tidak dapat membaca/menulisnya karena `platform.current_tenant_id()` memetakan UUID nol ke NULL (ditegakkan DB, ADR-002 Adendum 3 butir 2); operator membaca lewat policy SELECT `TO migrator` khusus baris sentinel |

### core-iam (`iam`)
```mermaid
erDiagram
  OUTLET ||--o{ USER_OUTLET_ROLE : ""
  USER ||--|{ USER_OUTLET_ROLE : ""
  ROLE ||--o{ USER_OUTLET_ROLE : ""
  ROLE ||--|{ ROLE_PERMISSION : ""
  ROLE ||--o{ ROLE_DEFAULT_GRANT : "izin bawaan yang pernah diterapkan"
  USER ||--o{ AUTH_SESSION : ""
  OUTLET ||--o{ PIN_DEVICE_THROTTLE : "per perangkat (device_id)"
  USER ||--o{ PIN_OVERRIDE_GRANT : "approver / pelaku"
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| outlet | tenant (akar level outlet) | `setup → active ⇄ temporarily_closed → closed`; kode unik per tenant; `setup → active` hanya oleh core-iam (BR-01-2), `active` tidak turun otomatis |
| user | tenant | profil staf di tenant: `active ⇄ disabled`; `disabled` berlaku pada request berikutnya, token yang masih hidup ditolak (CORE_IAM-003); `account_id` kosong untuk staf PIN saja. PIN (BR-01-9, CORE_IAM-002; status turunan kolom, `blocked` mengalahkan `locked`): `normal → locked` (`pin_failed_count` mencapai `auth.pin_max_attempts` → `pin_locked_until`) · `locked → normal` otomatis saat `pin_locked_until` lewat (`pin_consecutive_failures` tetap) atau lewat buka kunci · `normal → blocked` (`pin_consecutive_failures` mencapai batas blokir efektif → `pin_blocked_at`; percobaan yang sekaligus mencapai batas kunci → blokir menang; selama `locked` percobaan ditolak tanpa dihitung, jadi tidak ada `locked → blocked` langsung) · `blocked → normal` hanya lewat buka kunci `iam.pin.unlock` (audit) atau reset PIN. Buka kunci mengosongkan empat kolom PIN hanya bila status `locked`/`blocked` (status `normal` → tanpa perubahan & tanpa audit, `pin_failed_count`/`pin_consecutive_failures` tetap); tunduk hierarki peran (`role`); ditolak → status tetap, audit `auth.pin_unlocked` `result=rejected`, `after.rejectCode = ROLE_HIERARCHY` · `pin_reset_required` true saat perangkat tempat staf login PIN dalam jendela offline dicabut "dicuri" (ADR-003 #11, audit); selama true login PIN ditolak dan staf tidak ikut snapshot offline; kembali false hanya lewat reset PIN (CORE_IAM-007) |
| pin_device_throttle | outlet | satu baris per perangkat, unik (tenant, `device_id`); jendela tetap: hitung setiap `INVALID_CREDENTIALS` di perangkat itu (semua staf, termasuk `userId` tak dikenal; §4), mencapai batas → `blocked_until`; ditulis hanya core-iam (`device_id` = ID core-device, tanpa FK, agar tidak ada tepi core-iam → core-device) |
| role | tenant | lima peran bawaan BR-01-6 (`is_system`) tidak bisa dihapus; peran baru belum ada di Fase 1; menyimpan batas diskon manual. **Hierarki tindakan atas staf lain** (buka kunci PIN CORE_IAM-002, kelola staf CORE_IAM-007; `canActOn`): setiap peran target di tenant harus lolos — pelaku Owner → boleh; target Owner → hanya Owner; peran sistem vs sistem → pangkat target < pelaku (Konstanta §5, setara ditolak); melibatkan peran kustom → izin target ⊆ izin pelaku |
| role_permission | tenant | unik (role, permission); izin bawaan masuk lewat `syncSystemRoles`, boleh dicabut operator (audit) |
| role_default_grant | tenant | **buku izin bawaan yang pernah diterapkan** per (peran, izin), unik (tenant, role, permission), append-only (`app` SELECT/INSERT). Sumber izin bawaan = registry per modul pemilik (`MODULE_DEFAULT_PERMISSIONS`, CORE_IAM-002); sync hanya menambah `role_permission` untuk baris buku yang baru tercatat, jadi izin yang dicabut tidak kembali |
| user_outlet_role | outlet | `outlet_id` kosong = semua outlet; unik (user, outlet) `NULLS NOT DISTINCT`. Fase 1 (CORE_IAM-007): satu peran per staf untuk semua outletnya; baris kosong-outlet tidak digabung dengan baris per outlet; data konfigurasi, boleh dihapus/diganti (audit before/after) |
| auth_session | tenant | satu baris per refresh token, satu `family_id` per login; `kind` `pos_pin` (terikat perangkat) atau `backoffice` (tanpa perangkat, CORE_IAM-005). `active → rotated` (dipakai sekali, PLATFORM-005) · `active/rotated → revoked` (logout, pakai ulang di luar masa tenggang, staf nonaktif, reset PIN/kata sandi, perangkat dicabut: seluruh family). `expired` tidak ditulis: berlaku saat `expires_at` atau `family_expires_at` lewat. Baris hanya dihapus job PLATFORM-012, **per family utuh**, bila semua barisnya mati >30 hari |
| pin_override_grant | outlet | persetujuan PIN atasan sekali pakai (CORE_IAM-012; diskon, kelak void/refund F1-POS-6/7): `issued → consumed` (sekali, oleh `CoreIam.consumeOverride` dalam transaksi pemanggil; rollback pemanggil = tetap `issued`) · `issued → expired` (turunan: `expires_at` lewat, tidak ditulis). Ditulis hanya core-iam; core-pos mengonsumsi lewat facade. Tidak dihapus (volume kecil, jejak persetujuan) |

### core-device (`device`)
```mermaid
erDiagram
  DEVICE ||--o{ PRINTER : "host Bluetooth/USB (host_device_id)"
  PRINTER ||--o{ PRINT_ROUTE : ""
  PRINTER ||--o{ PRINT_JOB : ""
  DEVICE ||--o{ PRINT_JOB : "diklaim oleh"
  OUTLET_DEVICE_SETTINGS { uuid outlet_id }
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| device | outlet | `pending → active → retiring → revoked` (pensiun: `retiring_at` diisi server; hanya `/auth/device-sync` + `/pos/sync/*` diterima sampai perangkat melapor antrean kosong atau `retiring_at` + `retire_drain_hours` lewat, lalu `revoked`) · `active/retiring → revoked` "dicuri" (+ `token_version` naik, semua request 401, staf terkait `pin_reset_required`; ADR-003 #11). Rotasi token **tidak** menaikkan `token_version`. Jenis `pos/kds/print_station`; platform `android/ipad`; urutan nota terakhir dan hitungan antrean (`pending_offline_count`, `attention_count`) dilaporkan perangkat |
| outlet_device_settings | outlet | satu baris per outlet, **lazy** (tanpa baris = default §5); ditulis hanya core-device; audit saat diubah |
| printer | outlet | aktif/nonaktif; koneksi `bluetooth/usb` (host = perangkat Android/Print Station `host_device_id`) atau `airprint` (tanpa host); lebar 58/80 mm, `columns` override. Printer `airprint` hanya mencetak job yang dipicu ketukan di iPad itu sendiri (BR-04-15) |
| print_route | outlet | `route_key` (`receipt`, `order_copy`, `shift_report`, `station:<id>`) → printer; unik (outlet, route_key); `auto_print` (§5) untuk rute ber-operator; `station:<id>` selalu otomatis dan wajib ke printer host Android (BR-04-15) |
| print_job | outlet | `origin` enum(`server`, `offline_local`). `server`: `queued → claimed → printed`, `claimed → failed` (lease habis/gagal) `→ queued` selama `attempts` < 3, lalu tetap `failed` + peringatan kasir; `queued → cancelled`. Klaim & hasil hanya oleh perangkat `host_device_id` printernya (ADR-004 #5). `offline_local` = **dicetak langsung oleh perangkat POS** (online maupun offline; nama dipertahankan agar sama dengan CLAUDE.md/ADR-004): dicatat dalam transaksi order langsung `printed`, tanpa SSE, tidak pernah dikirim ke printer. Paling banyak satu job `trigger=auto` per (`source_ref`, `route_key`) — `offline_local` atau `server` — sehingga retry sinkron tidak membuat job ganda (ADR-004 #6); job `trigger=manual` (ketukan "Cetak", cetak ulang) tidak dibatasi |

### core-catalog (`catalog`)
```mermaid
erDiagram
  CATEGORY ||--o{ PRODUCT : ""
  PRODUCT ||--|{ VARIANT : ""
  MODIFIER_GROUP ||--|{ MODIFIER_OPTION : ""
  PRODUCT ||--o{ PRODUCT_MODIFIER_GROUP : ""
  MODIFIER_GROUP ||--o{ PRODUCT_MODIFIER_GROUP : ""
  VARIANT ||--o{ OUTLET_PRICE : "override per outlet"
  CATALOG_VERSION ||--o{ PRICE_SNAPSHOT : "versi yang digantikan"
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| category, product, variant, modifier_group, modifier_option | tenant | `active → archived` (tidak dihapus bila pernah terjual); produk punya ≥1 varian; varian punya `sku` unik per tenant, grup & opsi modifier punya `code` = kunci upsert impor CSV (BR-02-13); grup `min_select ≤ max_select`, `max_qty_per_option ≤ max_select`, grup `active` dapat dipenuhi, grup `archived` bila semua opsinya `archived`; opsi default aktif per grup ≤ `max_select`, opsi `archived` bukan default (BR-02-3) |
| product_modifier_group | tenant | unik (product, group); urutan tampil; `active → archived` (melepas tautan = `archived`, tidak dihapus; upsert pada unik mengaktifkan lagi tautan lama); pembaca hanya memakai tautan `active` |
| outlet_price | outlet | ketersediaan `available ⇄ sold_out`, `hidden`; `sold_out_until` `day_close/manual`; harga kosong = harga dasar; unik (outlet, variant) |
| catalog_version | outlet | unik (outlet); `version` integer naik 1 dalam transaksi setiap perubahan katalog yang berlaku di outlet. Baris dibuat **lazy** oleh core-catalog lewat upsert (bukan core-iam saat outlet dibuat, agar tidak ada tepi IAM→CATALOG); tanpa baris = versi 1. Satu-satunya jalur naik: `CoreCatalog.bumpVersionOnce(tx, reason)` (CORE_CATALOG-003), sekali per transaksi, untuk semua outlet tenant dari `CoreIam.outletIdsOfTenant` (semua status) = satu `UPDATE … WHERE tenant_id`; penulis katalog diserialkan kunci `catalog.write:<tenant>`. Hanya core-catalog yang menulis, dan setiap kenaikan menyalin harga versi lama ke `price_snapshot` dalam transaksi yang sama; core-pos hanya membaca lewat facade. Kunci snapshot POS offline = (`catalog_version.version`, `outlet_tax_settings.version`) (BR-02-11) |
| price_snapshot | outlet | **riwayat harga** versi katalog yang digantikan, untuk menghitung ulang order offline versi lama (ADR-003 #2/#6); append-only (`app` tanpa UPDATE/DELETE); unik (outlet, `catalog_version`). Ditulis core-catalog **di transaksi yang menaikkan `catalog_version`**: setelah baris versi dikunci (`UPDATE … RETURNING`) dan sebelum perubahan diterapkan, harga efektif outlet versi lama disalin (`ON CONFLICT DO NOTHING`); perubahan level tenant = satu baris per outlet. Versi kini selalu dibaca dari tabel hidup; tanpa baris `catalog_version` = versi 1 (default kolom, CHECK ≥1). Dibaca core-pos lewat `CoreCatalog.pricesAt(tx, outletId, version)` (baris versi dikunci `FOR SHARE` agar tidak berpacu dengan kenaikan versi); versi tak dikenal → `null`, pemanggil memakai harga kini. `GET /pos/snapshot` tidak menulis apa pun |

### core-pos (`pos`)
```mermaid
erDiagram
  ORDER ||--|{ ORDER_LINE : ""
  ORDER_LINE ||--o{ ORDER_LINE_MODIFIER : ""
  ORDER ||--o{ ORDER_DISCOUNT : ""
  ORDER ||--o{ PAYMENT : ""
  OUTLET_PAYMENT_METHOD ||--o{ PAYMENT : ""
  PAYMENT_CREDENTIAL ||--o{ OUTLET_PAYMENT_METHOD : ""
  PAYMENT ||--o{ PAYMENT_WEBHOOK_EVENT : ""
  ORDER ||--o{ REFUND : ""
  REFUND ||--|{ REFUND_LINE : ""
  ORDER_LINE ||--o{ REFUND_LINE : ""
  PAYMENT |o--o{ REFUND : "dikembalikan ke"
  OUTLET_TAX_SETTINGS ||--o{ TAX_SETTINGS_HISTORY : "versi yang digantikan"
  OUTLET_POS_SETTINGS { uuid outlet_id }
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| outlet_tax_settings | outlet | satu per outlet; versi naik setiap ubah (audit) |
| outlet_pos_settings | outlet | satu baris per outlet, **lazy** (tanpa baris = default §5 dari konstanta kontrak `OUTLET_POS_SETTINGS`: peringatan open bill lama, batas hari refund, wajib ref transfer); tabel + 3 kolom dibuat CORE_POS-009, dibaca CORE_POS-009/012, diubah hanya lewat CORE_POS-014 (upsert, audit) |
| tax_settings_history | outlet | **riwayat setelan pajak** versi yang digantikan (ADR-003 #2/#6); append-only (`app` tanpa UPDATE/DELETE); unik (outlet, `version`). Ditulis core-pos di transaksi `PUT` pajak yang menaikkan versi (CORE_POS-005): isi **sebelum** perubahan + versi lama. Versi kini dibaca dari `outlet_tax_settings`. Dibaca core-pos saat sinkron lewat `taxSettingsAt(tx, outletId, version)` (baris setelan dikunci `FOR SHARE`); versi tak dikenal → setelan kini. Hitung ulang = harga `CoreCatalog.pricesAt` + setelan ini, digabung core-pos |
| outlet_payment_method | outlet | aktif/nonaktif; `code` unik per outlet (kunci seed idempoten); `qris_dynamic` hanya bila credential `active`; setelan per metode (wajib referensi, kedaluwarsa QRIS) |
| payment_credential | outlet | `unverified → active → disabled`; rahasia terenkripsi |
| receipt_counter | outlet | nomor nota order buatan server (QR, aggregator); naik monoton per (outlet, seri) |
| order | outlet | `(baru) → paid` (order tunai kasir: dibuat dan dibayar dalam satu transaksi, CORE_POS-002); `(baru) → open` / `pending_acceptance`; `pending_acceptance → open → paid`; `pending_acceptance → rejected`; `open → voided`; `refund_status none/partial/full`; `fulfillment_status pending → ready → served`. CHECK konsistensi: `status = 'paid'` ⇔ `paid_at` terisi (CORE_POS-009); `status = 'voided'` ⇒ `void_reason`, `voided_by`, `voided_at` terisi (CORE_POS-011) |
| order_line, order_line_modifier | outlet | `order_line`: `active → voided` (CHECK: `voided` ⇒ `void_reason`, `voided_by`, `voided_at` terisi, CORE_POS-011); salinan nama/harga; `ready_at`/`served_at` diisi lewat facade atau kasir. `order_line_modifier`: tanpa kolom status sendiri, status = status `order_line` induknya (`active → voided` bersama baris, transaksi yang sama); tidak di-void atau diubah sendiri (ganti pilihan setelah submit = void baris + baris baru) |
| order_discount | outlet | sumber `manual/promotion/voucher/reward`; non-manual hanya lewat facade `CorePos.applyDiscount`; `source_id` ke crm |
| payment | outlet | `(baru) → succeeded` (tunai: dicatat lunas saat diterima kasir, satu transaksi dengan order); `(baru) → pending → succeeded`, `pending → failed / expired / cancelled` (non-tunai) |
| payment_webhook_event | outlet | `received → processed / rejected`; unik (provider, provider_event_id) |
| refund, refund_line | outlet | append-only (`app` SELECT/INSERT saja). Fase 1 `cash`/`transfer`: langsung `succeeded`. Tahap 3 `provider_reversal`: `pending → succeeded / failed` dicatat sebagai **baris status baru** (append-only, tanpa UPDATE). `amount` = uang yang benar-benar diterima (Σ `tendered − change_amount`, non-tunai `amount`); invarian per order: Σ `amount` ≤ uang diterima, Σ `tax_refunded` ≤ `order.tax_total`; refund `cash` tidak boleh membuat kas laci negatif (`CoreShift.availableCash`); order ber-payment `aggregator` tidak di-refund di Fase 1. `order.status` tetap `paid` (`refund_status none → full`, CORE_POS-012). Fase 2 parsial: `tax_refunded` = pajak(sisa sebelum) − pajak(sisa sesudah) per nota (pembulatan per nota tetap) dan unik parsial `(tenant_id, order_id)` harus diubah (migrasi baru) |

### core-shift (`shift`) dan core-report (`report`)
```mermaid
erDiagram
  OUTLET_SHIFT_SETTINGS ||--o{ SHIFT : "default kas awal & toleransi (outlet_id)"
  BUSINESS_DAY ||--o{ SHIFT : ""
  SHIFT ||--o{ CASH_MOVEMENT : ""
  DAILY_OUTLET_SUMMARY ||--|{ DAILY_ITEM_SALES : ""
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| outlet_shift_settings | outlet | satu per outlet; kas awal default, toleransi selisih, batas kas keluar, hitung buta, jeda tutup hari otomatis (audit saat diubah) |
| business_day | outlet | `open → close_pending → closed`; unik (outlet, tanggal usaha); hanya dibuat server |
| shift | outlet | `open → closed` (+ `force_closed`); satu shift `open` per perangkat; tumpang tindih dari offline diterima dengan flag `shift_overlap` |
| cash_movement | outlet | append-only; jenis `cash_in/cash_out/safe_drop/no_sale` |
| daily_outlet_summary | outlet | `published → superseded` (revisi); unik (outlet, tanggal, revisi) |
| daily_item_sales | outlet | per (ringkasan, varian) |

### mod-table-qr (`table_qr`) dan mod-kds (`kds`)
```mermaid
erDiagram
  AREA ||--o{ DINING_TABLE : ""
  TABLE_SESSION ||--|{ TABLE_SESSION_TABLE : "gabung meja"
  DINING_TABLE ||--o{ TABLE_SESSION_TABLE : ""
  STATION ||--o{ STATION_ROUTE : ""
  STATION ||--o{ KDS_TICKET : ""
  KDS_TICKET ||--|{ KDS_TICKET_ITEM : ""
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| area, dining_table | outlet | aktif/nonaktif; kode meja unik per outlet; token QR bisa dirotasi |
| table_session | outlet | `open → bill_requested → closed`, `cancelled`; satu sesi terbuka per meja |
| table_session_table | outlet | unik (session, table) |
| station | outlet | aktif/nonaktif; `output_mode screen/ticket/both`; ambang peringatan/terlambat (menit); tepat satu stasiun bawaan per outlet (unik), dibuat idempoten oleh handler mod-kds saat menerima `OutletModuleEnabled` MOD_KDS (BR-05-1) |
| station_route | outlet | kategori atau produk → stasiun; rute produk mengalahkan rute kategori |
| kds_ticket, kds_ticket_item | outlet | `new → ready` (bump 1 ketuk) · `new → in_progress → ready` (Mulai, opsional) · `ready → in_progress` (recall) · `ready → served` (opsional, hanya bila ada yang menandai diserahkan) · `cancelled` dari status mana pun sebelum `served`; `ready` boleh status akhir. Stasiun `output_mode=ticket` tidak di-bump: tiketnya menjadi `ready` saat menerima `OrderReady` core-pos untuk barisnya (idempoten). Urungkan bump hanya di klien (5 dtk, BR-05-5), tanpa transisi server. Flag `late_sync` (order tersinkron setelah offline; tanpa `print_job` stasiun, BR-05-10) |

### mod-inventory (`inventory`) [F2]
```mermaid
erDiagram
  INGREDIENT ||--o{ UNIT_CONVERSION : ""
  RECIPE ||--|{ RECIPE_LINE : ""
  INGREDIENT ||--o{ RECIPE_LINE : ""
  INGREDIENT |o--o{ RECIPE : "resep bahan setengah jadi"
  INGREDIENT ||--o{ STOCK_BALANCE : ""
  INGREDIENT ||--o{ STOCK_MOVEMENT : ""
  PRODUCTION_BATCH ||--|{ STOCK_MOVEMENT : ""
  WASTE_RECORD ||--|{ STOCK_MOVEMENT : ""
  STOCK_TRANSFER ||--|{ STOCK_TRANSFER_LINE : ""
  STOCK_TRANSFER ||--o{ STOCK_MOVEMENT : ""
  STOCK_COUNT ||--|{ STOCK_COUNT_LINE : ""
  STOCK_COUNT ||--o{ STOCK_MOVEMENT : ""
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| ingredient, unit_conversion | tenant | `active → archived`; jenis `raw/prep`; satuan dasar g/ml/pcs |
| recipe, recipe_line | tenant | `draft → active → superseded`; target = varian, opsi modifier (ID catalog) atau bahan `prep`; qty `Qty` |
| stock_balance | outlet | unik (outlet, bahan); qty boleh negatif; biaya rata-rata `UnitCost`; nilai stok `Rupiah`; stok minimum `min_qty` |
| stock_movement | outlet | append-only; jenis `sale/sale_reversal/receipt/return/transfer_out/transfer_in/production_in/production_out/waste/adjustment` |
| production_batch, waste_record | outlet | `draft → posted` |
| stock_transfer, stock_transfer_line | outlet (asal & tujuan) | `draft → sent → received`, `cancelled` sebelum `sent` |
| stock_count, stock_count_line | outlet | `draft → counting → submitted → approved`, `cancelled` |

### mod-procurement (`procurement`) [F2]
```mermaid
erDiagram
  SUPPLIER ||--o{ SUPPLIER_ITEM : ""
  PURCHASE_REQUEST ||--|{ PURCHASE_REQUEST_LINE : ""
  PURCHASE_REQUEST |o--o| PURCHASE_ORDER : "dikonversi"
  SUPPLIER ||--o{ PURCHASE_ORDER : ""
  PURCHASE_ORDER ||--|{ PURCHASE_ORDER_LINE : ""
  PURCHASE_ORDER |o--o{ GOODS_RECEIPT : "kosong = belanja langsung"
  GOODS_RECEIPT ||--|{ GOODS_RECEIPT_LINE : ""
  SUPPLIER_BILL |o--o{ GOODS_RECEIPT : "ditagih"
  SUPPLIER ||--o{ SUPPLIER_BILL : ""
  SUPPLIER_BILL ||--o{ SUPPLIER_PAYMENT : ""
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| supplier, supplier_item | tenant | aktif/nonaktif; pemasok punya termin bayar (hari); item = (pemasok, bahan, satuan beli, harga terakhir `UnitCost`) |
| purchase_request (+line) | outlet | `draft → submitted → approved / rejected → converted` |
| purchase_order (+line) | outlet | `draft → issued → partially_received → received → closed`, `cancelled` |
| goods_receipt (+line) | outlet | `draft → posted`; jenis `receipt/return/direct`; tidak diubah setelah posted; posting memanggil `Inventory.receiveStock(tx)` dalam transaksi yang sama |
| supplier_bill | outlet | `unpaid → partially_paid → paid`; tanda `mismatch` |
| supplier_payment | outlet | append-only; sumber dana `drawer/safe/transfer` |

### mod-crm (`crm`) [F2]
```mermaid
erDiagram
  LOYALTY_PROGRAM ||--o{ MEMBERSHIP_TIER : ""
  LOYALTY_PROGRAM ||--o{ REWARD : ""
  MEMBERSHIP_TIER ||--o{ CUSTOMER : ""
  CUSTOMER ||--o{ POINT_LEDGER : ""
  REWARD |o--o{ POINT_LEDGER : "ditukar"
  PROMOTION ||--o{ VOUCHER : ""
  PROMOTION ||--o{ PROMOTION_REDEMPTION : ""
  VOUCHER |o--o{ PROMOTION_REDEMPTION : ""
  CUSTOMER |o--o{ PROMOTION_REDEMPTION : ""
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| customer | tenant | `active ⇄ blocked`, `→ anonymized`; HP unik per tenant; waktu persetujuan wajib |
| loyalty_program, membership_tier, reward | tenant | satu program aktif per tenant; aktif/nonaktif; program menyimpan rasio poin, kedaluwarsa, dasar & jendela tier |
| point_ledger | tenant (+outlet) | append-only; jenis `earn/redeem/expire/reverse/adjust`; saldo = Σ |
| promotion | tenant (cakupan outlet) | `draft → active ⇄ paused → ended` |
| voucher | tenant | `issued → redeemed / expired / cancelled`; kode unik per tenant |
| promotion_redemption | tenant (+outlet) | `applied → finalized → reversed`; ID order disimpan |

### mod-delivery (`delivery`) [F3] dan mod-accounting (`accounting`) [F3]
```mermaid
erDiagram
  AGGREGATOR_CONNECTION ||--o{ AGGREGATOR_MENU_MAPPING : ""
  AGGREGATOR_CONNECTION ||--o{ AGGREGATOR_ORDER : ""
  GL_ACCOUNT |o--o{ GL_ACCOUNT : "induk"
  GL_ACCOUNT ||--o{ JOURNAL_LINE : ""
  GL_ACCOUNT ||--o{ POSTING_RULE : ""
  FISCAL_PERIOD ||--o{ JOURNAL_ENTRY : ""
  JOURNAL_ENTRY ||--|{ JOURNAL_LINE : ""
  JOURNAL_ENTRY |o--o| JOURNAL_ENTRY : "membalik"
  EXPENSE |o--o| JOURNAL_ENTRY : ""
```
| Entitas | Level | Siklus status / integritas |
|---|---|---|
| aggregator_connection | outlet | `pending → active → error → disconnected`; kredensial terenkripsi |
| aggregator_menu_mapping | outlet | `pending → synced / failed`; ID varian/opsi catalog ↔ ID item eksternal |
| aggregator_order | outlet | `received → accepted → ready → picked_up → completed`, `rejected/cancelled`; unik (koneksi, ID eksternal) |
| gl_account, posting_rule | tenant | aktif/nonaktif; bagan akun bawaan F&B; aturan = jenis event → akun debit/kredit |
| fiscal_period | tenant | `open → closed` per bulan |
| journal_entry, journal_line | tenant (+outlet dimensi) | append-only, seimbang; unik (event_id) agar tidak dijurnal ganda |
| expense | outlet | `draft → approved → posted`, `rejected` |

## 4. Atribut detail — slice E1 (login PIN → order tunai 2 item, PB1 kustom → total per nota, idempoten, isolasi tenant) + G1 just-in-time (modifier, metode bayar, rute cetak)
Semua entitas di bawah juga punya `id`, `tenant_id`, `created_at`, `updated_at` (kecuali disebut lain).

| Entitas | Atribut kunci (tipe logis) · aturan |
|---|---|
| platform.tenant | `code` text unik global (label, bukan kredensial) · `name` · `status` enum. Tanpa `tenant_id` |
| platform.account | `email` text unik global (disimpan huruf kecil) · `password_hash` (argon2id) · `must_change_password` bool (true bila dibuat/di-reset dengan kata sandi sementara) · `status` · `failed_login_count` int ≥0 (0; reset saat terkunci atau login sukses) · `login_locked_until` Waktu? · `token_version` int ≥1 (1; naik saat ganti/reset kata sandi) · `password_changed_at` Waktu? (CORE_IAM-005/006/008). Tanpa `tenant_id`; dibaca/ditulis hanya lewat fungsi `sys_fn` |
| platform.account_login_grant | `id` uuid `gen_random_uuid()` (v4, 122 bit acak) · `kind` enum(challenge, ticket) · `account_id` · `expires_at` Waktu (challenge +60 dtk, ticket +5 mnt sejak login; tiket pengganti menyalin `expires_at` tiket asal; konstanta keamanan) · `consumed_at` Waktu? (diisi sekali: `UPDATE … WHERE consumed_at IS NULL AND expires_at > now() RETURNING`) · `created_at`. Tanpa `tenant_id`, tanpa `updated_at`; `sys_fn` INSERT + UPDATE(`consumed_at`) saja |
| platform.subscription | `tenant_id` · `status` enum(trial, active, past_due, cancelled) (trial) · `outlet_quota` int ≥1 (1) · `started_at` Waktu · `ended_at` Waktu? · satu baris tidak `cancelled` per tenant |
| platform.user_tenant_membership | `account_id` · `tenant_id` · `user_id` (iam.user) · `status` · unik (account, tenant) |
| platform.platform_setting | `key` text unik · `value` json (tervalidasi skema per kunci, §5) · `updated_by` (admin Seduhin) · `updated_at`. Tanpa `tenant_id` |
| platform.pairing_code | `tenant_id`, `outlet_id` · `code_hash` · `device_kind` · `expires_at` (dibuat + `pairing.code_ttl_minutes`) · `used_at`?, `used_by_device_id`? · `failed_attempts` int · `created_by` |
| iam.outlet | `code` text 2–6 huruf kapital unik per tenant (prefiks nota) · `name` · `timezone` enum(Asia/Jakarta, Asia/Makassar, Asia/Jayapura) · `day_cutoff` time 00:00–12:00 (04:00) · `day_cutoff_next` time?, `day_cutoff_next_from` date? (perubahan jam tutup hari berlaku mulai tanggal usaha itu; `CoreIam.outletClock(tx, outletId, at) → {timezone, businessDate, cutoff}` menghitung murni dari 3 kolom tanpa menulis; pasangan `_next` dipindah ke `day_cutoff` saat PATCH berikutnya ≥3 hari sesudah berlaku, CORE_IAM-009) · `timezone` hanya diubah saat `setup` · `npwpd` text? · `receipt_header`/`receipt_footer` text · `status` · `first_pos_paired_at` Waktu? (diisi lewat `CoreIam.recordPosDevicePaired`) |
| iam.user | `account_id`? · `display_name` text 1–40 · unik parsial (`tenant_id`, `lower(display_name)`) bila `status = active` (CORE_IAM-007) · `pin_hash` text? (argon2id, 6 digit) · `pin_failed_count` int (salah PIN sejak kunci terakhir; reset saat terkunci, login sukses, buka kunci atas status `locked`/`blocked`, atau reset PIN) · `pin_locked_until` Waktu? · `pin_consecutive_failures` int ≥0 (0; reset hanya oleh login sukses user itu, buka kunci, atau reset PIN; CORE_IAM-002) · `pin_blocked_at` Waktu? (diisi saat gagal beruntun mencapai batas; CORE_IAM-002) · `pin_reset_required` bool (false; ADR-003 #11) · `status` |
| iam.pin_device_throttle | `outlet_id` · `device_id` (unik per tenant, ID core-device tanpa FK) · `window_started_at` Waktu · `failed_count` int ≥0 · `blocked_until` Waktu? · CORE_IAM-002; diubah per percobaan gagal dengan upsert di bawah kunci baris; `blocked_until` dipasang saat `failed_count >= auth.pin_device_max_failures`; audit hanya oleh percobaan yang memasang `blocked_until`. Dinaikkan oleh setiap hasil `INVALID_CREDENTIALS` (PIN salah; `userId` tak dikenal, nonaktif, tanpa PIN, atau tenant lain); 429, 403 `USER_NOT_IN_OUTLET`, dan 423 tidak menaikkan |
| iam.role / role_permission | `code`, `name`, `is_system` bool, `manual_discount_limit_bp` Bp 0–10000 (Owner/Manager 10000, lainnya 0) / (`role_id`, `permission` text, mis. `pos.order.create`, `pos.payment.cash`, `shift.open`). `defaults_version` dihapus CORE_IAM-002 (diganti buku di bawah) |
| iam.role_default_grant | `role_id` · `permission` text (prefiks = modul pendaftar) · unik (`tenant_id`, `role_id`, `permission`) · `created_at` (= saat pertama diterapkan). Tanpa `updated_at` (append-only). Isi awal migrasi CORE_IAM-002: izin bawaan dengan `sinceVersion ≤ defaults_version` per peran |
| iam.user_outlet_role | `user_id`, `role_id`, `outlet_id`? · unik (user, outlet) `NULLS NOT DISTINCT` |
| iam.pin_override_grant | `outlet_id` · `jti` uuid, unik (`tenant_id`, `jti`) (= klaim `jti` token override) · `approver_user_id`, `actor_user_id` (iam.user; CHECK berbeda) · `permission` text (izin terdaftar, mis. `pos.discount.override`) · `max_bp` Bp? 1–10000 (CHECK `(permission = 'pos.discount.override') = (max_bp IS NOT NULL)`; izin tanpa batas seperti void/refund F1-POS-6/7 → NULL) · `expires_at` Waktu (dibuat + `auth.pin_override_ttl_seconds`) · `consumed_at` Waktu? · `consumed_ref` text? (mis. `order:<id>`; CHECK keduanya kosong atau keduanya terisi) · `created_at`. Tanpa `updated_at`; `app` SELECT/INSERT + UPDATE kolom `consumed_at`, `consumed_ref` saja, tanpa DELETE; konsumsi = `UPDATE … WHERE consumed_at IS NULL AND expires_at > now() RETURNING`; 0 baris → baca ulang baris `jti`: `consumed_at` terisi → `OVERRIDE_TOKEN_USED`, tidak ada/kedaluwarsa → `OVERRIDE_TOKEN_INVALID`. Token tidak disimpan (hanya `jti`). CORE_IAM-012 |
| iam.auth_session | `user_id` · `device_id`? (wajib bila `kind = pos_pin`, kosong bila `backoffice`; refresh hanya dari perangkat yang sama) · `kind` enum(backoffice, pos_pin) · `account_id`?, `account_token_version` int? (wajib bila `backoffice`; refresh ditolak bila ≠ `account.token_version`, CORE_IAM-005) · `grace_used` bool (false) · `family_id` uuid · `refresh_token_hash` text unik (SHA-256 token: opaque 32 byte untuk `pos_pin`, seluruh token bertanda tangan untuk `backoffice`; token mentah tidak disimpan) · `status` enum(active, rotated, revoked) (active) · `rotated_at`? · `expires_at` Waktu (rotasi terakhir + `auth.pos_refresh_idle_hours` / `auth.backoffice_refresh_idle_hours`) · `family_expires_at` Waktu (login + `auth.pos_session_max_hours` / `auth.backoffice_session_max_hours`, tidak diperpanjang) · `revoked_at`? · `app` tanpa DELETE (PLATFORM-005). CHECK (`0007`): `device_id` wajib bila `pos_pin`, `grace_used` hanya bila `rotated_at` terisi; CORE_IAM-005 menambah CHECK `device_id IS NULL` + `account_id`/`account_token_version` wajib bila `backoffice` (kosong bila `pos_pin`). **Trigger kolom-tak-berubah** (`0008`, `auth_session_transition_guard`): `id`, `tenant_id`, `user_id`, `device_id`, `kind`, `family_id`, `refresh_token_hash`, `expires_at`, `family_expires_at`, `created_at` tetap sejak terbit (CORE_IAM-005 menambah `account_id`, `account_token_version`); `grace_used` hanya `false → true`; `rotated_at` diisi sekali; `revoked` final; `rotated` tidak kembali `active`. **Kunci family** (`0020`, QA-P005-01): setiap jalur yang mengubah status token satu family (refresh, logout, revoke) mengambil advisory lock transaksi per (`tenant_id`, `family_id`) lalu membaca ulang; trigger DB menolak INSERT ke family yang sudah punya baris `revoked`, dan mencabut satu token mencabut sisa family-nya. Jalur yang mencabut **banyak** family dalam satu transaksi (reset PIN, cabut perangkat, nonaktifkan staf oleh admin, reset/ganti sandi) wajib mengunci semua family-nya **terurut `family_id`** sebelum mencabut, agar tidak deadlock dengan refresh yang sedang berjalan |
| platform.processed_event | `event_id` (outbox, tanpa FK) · `handler` text · unik (`event_id`, `handler`) · `outcome` enum(done, skipped_module_inactive) (done) · `processed_at` Waktu · `app` SELECT/INSERT saja (PLATFORM-007/009) |
| platform.outlet_module | `outlet_id` (iam, tanpa FK) · `module` enum (modul opsional di `packages/contracts`) · `enabled` bool · `config` json (default `configSchema` modul saat aktivasi pertama; `{}` bila modul tanpa setelan) · unik (`tenant_id`, `outlet_id`, `module`) · `app` tanpa DELETE (PLATFORM-009/010) |
| device.device | `outlet_id` · `code` text unik per outlet (bagian nomor nota) · `kind` enum · `platform` enum · `status` enum(pending, active, retiring, revoked) · `paired_at`, `retiring_at`?, `revoked_at`?, `revoke_reason` enum(retired, stolen)? · `last_seen_at` (jam server, ditulis paling cepat tiap 60 dtk) · `token_version` int (1; naik **hanya** saat dicabut "dicuri"; rotasi token tidak menaikkan; klaim `ver` token harus sama) · `last_receipt_seq` int ≥0 (dinaikkan server ke max nomor yang diterima) · `pending_offline_count`, `attention_count` int ≥0 (dilaporkan perangkat, terpisah; ADR-003 #8) · `app_version` text? (dilaporkan perangkat; syarat buang versi kontrak N-1, ADR-003 #18) · `counts_reported_at` Waktu? |
| device.outlet_device_settings | `outlet_id` (unik) · `retire_drain_hours` int 1–168 (72) · `device_sync_max_per_hour` int 10–120 (30; penukaran `POST /auth/device-sync` per perangkat per jam). Tanpa baris = default |
| device.printer | `outlet_id` · `name` text 1–40 · `connection` enum(bluetooth, usb, airprint) · `host_device_id`? (wajib bila bluetooth/usb, perangkat Android outlet yang sama; kosong bila airprint) · `paper_width` enum(58, 80) · `columns` int? ∈ {32, 42, 48} (kosong = 58→32, 80→48) · `ble_chunk_bytes` int? (20–180, diingat klien) · `is_active` bool |
| device.print_job | `outlet_id` · `printer_id` · `route_key` · `origin` enum(server, offline_local) · `trigger` enum(auto, manual) · `status` enum(queued, claimed, printed, failed, cancelled) · `source_ref` text (mis. `order:<id>`, `shift:<id>`, `kds_ticket:<id>`) · `payload_version` int · `render_payload` json (data cetak dari pemanggil, tanpa rahasia) · `attempts` int 0–3 · `lease_until` Waktu? (klaim + 60 dtk) · `claimed_by_device_id`? · `error` text? · `printed_at` Waktu? · unik parsial (`tenant_id`, `source_ref`, `route_key`) bila `trigger = auto` |
| shift.outlet_shift_settings | `outlet_id` (unik) · `default_opening_float` Rupiah (0) · `cash_variance_tolerance` Rupiah (10.000) · `cash_out_approval_limit` Rupiah (100.000) · `blind_close` bool (true) · `day_auto_close_delay_minutes` int 0–360 (60) |
| catalog.category / product | `name`, `sort_order`, `status` / `category_id`, `name`, `taxable` bool (true), `requires_preparation` bool (true), `status` |
| catalog.modifier_group | `code` text 1–40 unik per tenant (kunci CSV; kosong → dibuat server `G` + 6 base32; terisi tak dikenal → `NOT_FOUND`; ganda dalam satu operasi → `DUPLICATE_CODE`) · `name` · `min_select` int ≥0 (0) · `max_select` int ≥1 (1) · CHECK `min_select ≤ max_select` · `max_qty_per_option` int 1–10 (1) · CHECK `max_qty_per_option ≤ max_select` · `sort_order` int · `status` (`archived` bila semua opsinya `archived`, `active` lagi bila ada opsi aktif). Grup `active` wajib dapat dipenuhi: jumlah opsi `active` × `max_qty_per_option` ≥ `min_select`, selain itu `MIN_SELECT_UNSATISFIABLE` (CORE_CATALOG-003) |
| catalog.modifier_option | `group_id` · `code` text 1–40 unik per (tenant, group) (kunci CSV; kosong → dibuat server `O` + 6 base32; terisi tak dikenal → `NOT_FOUND`; ganda dalam satu operasi → `DUPLICATE_CODE`) · `name` · `price_delta` Rupiah ≥0 (0) · `is_default` bool (false) · `sort_order` int · `status`. Validasi service + impor CSV: opsi default `active` per grup ≤ `max_select`; opsi `archived` tidak boleh default (mengarsipkan mengosongkan `is_default`). Setiap perubahan grup/opsi/tautan menaikkan `catalog_version` (BR-02-11) |
| catalog.product_modifier_group | `product_id`, `group_id` (unik) · `sort_order` int · `status` (`active`/`archived`; `app` tanpa DELETE) |
| catalog.variant | `product_id` · `sku` text 1–40 unik per tenant (kunci stabil impor CSV; dibuat otomatis bila kosong, berawalan huruf `V` agar tidak diubah spreadsheet; kode grup/opsi otomatis `G…`/`O…`) · `name` · `base_price` Rupiah ≥0 · `is_default` bool · `status` |
| catalog.outlet_price | `outlet_id`, `variant_id` (unik) · `price` Rupiah? · `availability` enum · `sold_out_until` enum(day_close, manual)? (day_close saat ditandai habis) |
| catalog.price_snapshot | `outlet_id` · `catalog_version` int ≥1 (versi yang digantikan) · `app` SELECT/INSERT saja · unik (`tenant_id`, `outlet_id`, `catalog_version`) · `prices` json (`{variants: {id: {price, taxable, productId, name, status}}, options: {id: {priceDelta, name, status}}}`, harga efektif outlet pada versi itu) · `created_at`. Tanpa `updated_at` (append-only) |
| pos.tax_settings_history | `outlet_id` · `version` int ≥1 (versi yang digantikan) · unik (`tenant_id`, `outlet_id`, `version`) · `settings` json (salinan `OutletTaxSettings`, skema CORE_POS-001) · `created_at` (= saat digantikan). Tanpa `updated_at` (append-only) |
| pos.outlet_tax_settings | `outlet_id` (unik) · `price_includes_tax` bool (false) · `tax_bp` Bp 0–1000 (1000) · `sc_bp` Bp 0–10000 (0) · `sc_base` enum(after_discount, before_discount) (after_discount) · `tax_on_service_charge` bool (true) · `cash_rounding_mode` enum(none, down) (none) · `cash_rounding_unit` int ∈ {100,500,1000} (100) · `version` int |
| pos.outlet_pos_settings | `outlet_id` (unik) · `open_bill_stale_warn_minutes` int 0–1440 (120) · `refund_max_days` int 0–30 (7) · `refund_transfer_requires_reference` bool (true). Rentang & default = konstanta `OUTLET_POS_SETTINGS` (`packages/contracts`, pola `OFFLINE_PIN_WINDOW_HOURS`). Tanpa baris = default §5 (lazy; dibuat CORE_POS-009, diubah CORE_POS-014) |
| pos.outlet_payment_method | `outlet_id` · `code` text, unik (`tenant_id`, `outlet_id`, `code`) = kunci seed idempoten handler `OutletCreated` · `kind` enum(cash, qris_static, edc, qris_dynamic, aggregator, transfer) · `label` · `provider` enum(manual, midtrans) · `credential_id`? · `is_active` · `requires_reference` bool (true; qris_static/edc) · `qris_expiry_minutes` int 15–60 (15; qris_dynamic). Seed outlet baru (G1-4, `ON CONFLICT (tenant_id, outlet_id, code) DO NOTHING`): `cash` Tunai aktif · `qris_static` QRIS dan `edc` EDC aktif, `requires_reference` ya · `gofood`, `grabfood`, `shopeefood` kind `aggregator` nonaktif. Seed E1 (`E1-seed.md`) hanya `cash` |
| device.print_route | `outlet_id` · `route_key` text (unik per outlet) · `printer_id` · `auto_print` bool (true). Rute perangkat ikut snapshot offline POS. `station:<id>` mengabaikan `auto_print` (selalu cetak) dan ditolak bila printernya `airprint` (BR-04-15) |
| pos.order | `outlet_id` · `receipt_no` text unik per outlet (`OUTLET-DEVICE-urut`, sufiks bila bentrok) · `device_id`?, `cashier_user_id`? (wajib bila `channel = pos`, CHECK `order_pos_actor_ck`; boleh kosong untuk kanal selain `pos`, mis. pesanan QR atau aggregator) · `channel` enum(pos, table, qr, aggregator) · `service_type` enum(dine_in, take_away, delivery) · `status` · `fulfillment_status` · `business_date` date · `table_session_id`?, `customer_id`?, `label`? · `version` int ≥1 (1; kunci optimistik open bill/void, CORE_POS-009/011/013) · salinan pajak: `price_includes_tax`, `tax_bp`, `sc_bp`, `sc_base`, `tax_on_service_charge`, `cash_rounding_mode`, `cash_rounding_unit`, `tax_settings_version` · uang (Rupiah): `gross_total`, `discount_total`, `net_total`, `taxable_net_total`, `service_charge`, `tax_total`, `rounding_total` (≤0), `grand_total`, `paid_total` · `refund_status` · `void_reason`?, `voided_by`?, `voided_at`?, `void_approved_by`? (CORE_POS-011) · `catalog_version` int? (versi snapshot yang dirujuk klien; kosong = order E1/online lama) · `flags` set (`price_mismatch`, `shift_closed`, `shift_overlap`, `device_revoked`, `receipt_no_conflict`, `late_sync`, `unverified_actor`, `staff_inactive`; ADR-003 #5/#6/#7/#9) · **nilai klien di samping nilai resmi server** (ADR-003): `client_total` Rupiah? (total ditagih menurut klien; berbeda dari `grand_total` → flag `price_mismatch` + audit `pos.price_mismatch`, kedua nilai disimpan) · `client_receipt_no` text? (nomor usulan klien bila server memakai nomor lain, flag `receipt_no_conflict`) · `created_offline` bool · `client_created_at` Waktu? (informasi saja; aturan waktu memakai jam server) · `paid_at` Waktu?. `id` = `Idempotency-Key` untuk order tunai POS (UUIDv7 dibuat klien) |
| pos.order_line | `order_id` · `line_no` int · `variant_id`, `product_id` · `name_snapshot`, `variant_name_snapshot` · `unit_price`, `modifiers_total` Rupiah · `qty` Qty >0 · `taxable` bool · `gross_amount`, `discount_amount`, `net_amount` Rupiah · `status` · `void_reason`?, `voided_by`?, `voided_at`?, `void_approved_by`? (CORE_POS-011) · `submitted_at`, `ready_at`, `served_at` Waktu? · `UNIQUE(tenant_id, outlet_id, id)` untuk FK komposit `order_line_modifier` & `order_discount` (CORE_POS-007) |
| pos.order_line_modifier | `outlet_id` · `order_line_id` (FK komposit `(tenant_id, outlet_id, order_line_id)` → `order_line`) · `modifier_option_id`, `modifier_group_id` (ID catalog tanpa FK) · `group_name_snapshot`, `option_name_snapshot` text · `price_delta` Rupiah ≥0 · `qty` int 1–10 (hitungan pilihan opsi per 1 unit baris, bukan Qty `numeric`; ≤ `max_qty_per_option`) · `created_at` (append-only, tanpa `updated_at`, `app` SELECT/INSERT saja; status ikut `order_line`, CORE_POS-007) |
| pos.order_discount | `order_id` (FK komposit → `order`), `order_line_id`? (FK komposit → `order_line`; CHECK `(scope = 'item') = (order_line_id IS NOT NULL)`) · `scope` enum(item, order) · `source` enum(manual, promotion, voucher, reward) (manual) · `source_id`? (CRM Fase 2) · `value_type` enum(percent, fixed) · `value_bp` int? 1–10000 (wajib bila `percent`, kosong bila `fixed`) · `amount` Rupiah >0 · `reason` text (`singleLineText(200, 3)`) · `applied_by` uuid · `approved_by` uuid? (approver dari `iam.pin_override_grant` yang dikonsumsi order ini; ID tanpa FK) · `created_at` (append-only, tanpa `updated_at`, `app` SELECT/INSERT saja; CORE_POS-008) |
| pos.payment | `order_id` · `shift_id`?, `received_by`? (user) — wajib bila pembayaran diterima kasir di POS (service mengisi dari `CoreShift.currentShift` perangkat dan user token; tunai E1: `received_by` = `order.cashier_user_id`); kosong hanya untuk pembayaran yang lunas tanpa kasir (webhook QRIS dinamis pesanan QR bayar online), yang masuk rekap hari usaha, bukan rekap shift · `payment_method_id` + salinan `kind` · `amount` Rupiah >0 (diterapkan ke order; tanpa metode bayar Rp0: order komplimen seluruh nota (total sebelum pembulatan tunai = 0 dan `discount_total > 0`; BR-04-16 menjamin total > 0 tidak pernah ditagih 0) lunas tanpa baris `payment`, sehingga tidak muncul di rekap metode bayar shift — F1-REP menghitungnya dari `order`/`order_discount`; `OrderPaid@2` tetap membawa `shiftId`, CORE_POS-008) · `tendered` Rupiah? · `change_amount` Rupiah ≥0 (tunai; = `tendered − amount`, kecuali order ber-flag `price_mismatch`: nilai kembalian yang benar-benar diberikan klien, sehingga selisih masuk variance shift, ADR-003 #6) · `status` · `reference`? · `paid_at` |
| pos.refund | `order_id` (FK komposit → `order`), `payment_id`? (FK komposit → `payment`), `shift_id`? (wajib bila `refund_method = cash`), `business_date` date · `refund_method` enum(cash, transfer, provider_reversal) · `amount` Rupiah >0 (uang diterima, §3) · `tax_refunded`, `service_charge_refunded` Rupiah ≥0 · `rounding_refunded` Rupiah ≤0 · `status` enum(pending, succeeded, failed) (`succeeded` pada Fase 1) · `reason` text (`singleLineText(200, 3)`) · `reference`? · `refunded_by`, `approved_by`? uuid · `refunded_at`, `created_at` · unik parsial (`tenant_id`, `order_id`) bila `status = succeeded` (Fase 1 refund penuh; diubah lewat migrasi baru saat refund parsial Fase 2) · `UNIQUE(tenant_id, outlet_id, id)` untuk FK `refund_line` · tanpa `updated_at`, append-only (`app` SELECT/INSERT saja, CORE_POS-012) |
| pos.refund_line | `refund_id` (FK komposit → `refund`), `order_line_id` (FK komposit → `order_line`) · `qty` Qty >0 · `amount` Rupiah ≥0 · `created_at` · tanpa `updated_at`, append-only (`app` SELECT/INSERT saja, CORE_POS-012) |
| shift.business_day | `outlet_id` · `business_date` date (unik per outlet) · `status` · `closed_by`?, `closed_at`? |
| shift.shift | `outlet_id`, `device_id`, `business_day_id` (diisi server) · `opened_by`, `opened_at`, `opening_float` Rupiah · `opened_offline` bool · `flags` set (`shift_overlap`) · `status` · `closed_by`?, `closed_at`?, `counted_cash` Rupiah?, `counted_denominations` json?, `expected_cash` Rupiah?, `variance` Rupiah?, `variance_reason`?, `variance_approved_by`?, `force_closed` bool |
| platform.idempotency_record | (`tenant_id`, `key` uuid) unik · `scope` text · `request_hash` text · `status` · `response_status` int · `response_body` json · `expires_at` Waktu (dibuat + 30 hari, konstanta §5). Setelah dibersihkan, replay order tunai dikenali dari `pos.order.id` (ADR-003 #7) |
| platform.outbox_event | `id` UUIDv7 (kunci idempotensi handler) · `tenant_id` · `outlet_id`? · `type` · `version` int (versi skema event) · `payload` json · `occurred_at`, `published_at`? · `seq` bigint? unik, kosong sampai relay mempublikasikan lalu diisi urut naik = kursor SSE `?since=<seq>` |
| platform.audit_log | `tenant_id` (tanpa FK; untuk `tenant.provision` = ID tenant baru, juga saat ditolak; untuk audit tanpa tenant — `tenant.resolve` kode tak ditemukan (CORE_IAM-004), `auth.password_locked` (CORE_IAM-005), `account.password_change` mode wajib (CORE_IAM-006) — = sentinel UUID nol, aturan baca/tulis di §3 dan ADR-002 Adendum 3 butir 2; uji: `app` dengan `set_config` UUID nol dalam 3 ejaan (huruf kecil, huruf besar, `{…}`) membaca 0 baris dan INSERT ditolak) · ditulis aplikasi hanya lewat `audit.record` (PLATFORM-011; `before`/`after` disamarkan untuk kunci rahasia, ≤16 KB) · `outlet_id`? · `actor_user_id`?, `actor_device_id`?, `actor_label`? (mis. `platform-cli`) · `action` text · `result` enum(ok, rejected) (ok) · `entity_type`, `entity_id` · `before`/`after` json · `reason`? · `approved_by`? · `occurred_at`. Indeks: (`tenant_id`, `occurred_at`) untuk baca per tenant; (`action`, `occurred_at`) lintas tenant untuk rate-limit `tenant.provision` (dibaca `sys_fn`, hanya kolom `action`/`occurred_at`, PLATFORM-004) |

**Invarian E1** (diuji di `packages/contracts/src/pos/pricing`): `net_total = gross_total − discount_total = Σ order_line.net_amount`;
`grand_total = net_total + service_charge + (tax_total` bila exclude, atau PB1 atas SC bila include`) + rounding_total`
(rumus lengkap BR-04-3: dasar SC tanpa porsi PB1; PB1 atas SC hanya atas bagian SC dari baris kena PB1, `SC_kena`; SC = 0 bila net 0);
`paid_total = Σ payment.amount (succeeded) = grand_total` saat `paid`; `change_amount = tendered − amount` (tunai, ≥0).
Contoh: exclude, PB1 10%, SC 0%, item Rp28.000 + Rp25.000 → net 53.000, PB1 5.300, total 58.300. Include, PB1 10%, SC 5%,
SC kena PB1, net 55.000 → DPP 50.000, PB1 menu 5.000, SC 2.500, PB1 SC 250, total 57.750.

## 5. Katalog setelan
Nilai kebijakan yang bisa berbeda antar kafe. Default terisi otomatis saat tenant/outlet/entitas dibuat. "Diubah oleh" = peran default
pemegang izin terkait; izin dapat dipindah Owner lewat `role_permission`. Setelan level platform hanya diubah admin Seduhin.
Audit "ya" = perubahan masuk `audit_log` (nilai lama/baru). Setelan pajak hanya berlaku untuk order baru (disalin ke `order`).

| Setelan (BR) | Entitas.field | Level | Default | Rentang/pilihan | Diubah oleh | Audit |
|---|---|---|---|---|---|---|
| Kuota outlet aktif (01-2) | platform.subscription.outlet_quota | platform (per tenant) | 1 | ≥1 | Admin Seduhin | ya |
| Masa tenggang `past_due` (01-13) | platform.platform_setting `billing.past_due_grace_days` | platform | 7 hari | 0–30 | Admin Seduhin | ya |
| Perilaku `suspended` (01-13) | platform.platform_setting `billing.suspended_pos_mode` | platform | `finish_open_shift` | `finish_open_shift` / `block_all` | Admin Seduhin | ya |
| Batas salah PIN (01-9) | platform.platform_setting `auth.pin_max_attempts` | platform | 5 | 3–10; luar rentang → default | Admin Seduhin | ya |
| Lama kunci PIN (01-9) | platform.platform_setting `auth.pin_lock_minutes` | platform | 15 mnt | 5–60, luar rentang → default; juga panjang jendela & lama tunda throttle perangkat | Admin Seduhin | ya |
| Batas gagal PIN beruntun → blokir (01-9, CORE_IAM-002) | platform.platform_setting `auth.pin_max_consecutive_failures` | platform | 10 | 3–10, luar rentang → default; nilai efektif = max(setelan, `auth.pin_max_attempts`) (PIN = memorized secret, NIST SP 800-63B §5.2.2 / rev4 §3.2.2: ≤100; default 10 lebih ketat) | Admin Seduhin | ya |
| Batas gagal PIN per perangkat (01-9, CORE_IAM-002) | platform.platform_setting `auth.pin_device_max_failures` | platform | 20 per `auth.pin_lock_minutes` | 10–100; luar rentang → default | Admin Seduhin | ya |
| Jendela login PIN offline (03-12) | platform.platform_setting `auth.offline_pin_window_hours` | platform | 24 jam | 1–72 | Admin Seduhin | ya |
| Masa berlaku kode pairing (01-10) | platform.platform_setting `pairing.code_ttl_minutes` | platform | 10 mnt | 5–30 | Admin Seduhin | ya |
| Batas provisioning tenant per jam (PLATFORM-004) | platform.platform_setting `provisioning.max_per_hour` | platform | 5 | 1–50 | Admin Seduhin | ya |
| Batas percobaan pairing (01-10) | platform.platform_setting `pairing.max_attempts` | platform | 5 | 3–10 | Admin Seduhin | ya |
| Sesi PIN POS: masa diam refresh (01-9, PLATFORM-005) | platform.platform_setting `auth.pos_refresh_idle_hours` | platform | 4 jam | 1–12 | Admin Seduhin | ya |
| Sesi PIN POS: umur maksimum (01-9, PLATFORM-005) | platform.platform_setting `auth.pos_session_max_hours` | platform | 16 jam (login PIN ulang ≥1×/hari) | 8–24 | Admin Seduhin | ya |
| Masa tenggang pakai ulang refresh token (PLATFORM-005) | platform.platform_setting `auth.refresh_reuse_grace_seconds` | platform | 30 dtk (bawaan Okta) | 0–60 | Admin Seduhin | ya |
| Batas resolve kode tenant CLI per jam (ADR-002 Ad. 2, CORE_IAM-004) | platform.platform_setting `cli.resolve_max_per_hour` | platform | 60 | 10–600 | Admin Seduhin | ya |
| Batas stream SSE per outlet (PLATFORM-008) | platform.platform_setting `sse.max_streams_per_outlet` | platform | 20 | 5–100 | Admin Seduhin | ya |
| Batas stream SSE per proses API (PLATFORM-008) | platform.platform_setting `sse.max_streams_per_process` | platform | 500 | 100–5.000 | Admin Seduhin | ya |
| Batas salah kata sandi backoffice → kunci akun (01-9, CORE_IAM-005) | platform.platform_setting `auth.password_max_attempts` | platform | 10 | 5–100 (NIST SP 800-63B ≤100) | Admin Seduhin | ya |
| Lama kunci akun backoffice (01-9, CORE_IAM-005) | platform.platform_setting `auth.password_lock_minutes` | platform | 15 mnt | 5–1.440 | Admin Seduhin | ya |
| Panjang minimum kata sandi (01-9, CORE_IAM-006) | platform.platform_setting `auth.password_min_length` | platform | 15 | 15–64 (NIST SP 800-63B-4: sandi faktor tunggal ≥15) | Admin Seduhin | ya |
| Sesi backoffice: masa diam refresh (CORE_IAM-005) | platform.platform_setting `auth.backoffice_refresh_idle_hours` | platform | 168 jam (7 hari) | 1–720 | Admin Seduhin | ya |
| Sesi backoffice: umur maksimum (CORE_IAM-005) | platform.platform_setting `auth.backoffice_session_max_hours` | platform | 720 jam (30 hari, OWASP ASVS L1) | 24–720 | Admin Seduhin | ya |
| Batas reset kata sandi oleh operator per jam, dihitung per tenant konteks (01-9, CORE_IAM-008) | platform.platform_setting `cli.password_reset_max_per_hour` | platform | 10 per tenant per 1 jam bergulir | 1–50 | Admin Seduhin | ya |
| Masa kuras antrean perangkat pensiun (01-11, ADR-003 #11) | device.outlet_device_settings.retire_drain_hours | outlet | 72 jam | 1–168 | Owner | ya |
| Batas penukaran token sinkron per perangkat (ADR-003 #9) | device.outlet_device_settings.device_sync_max_per_hour (`auth.device_sync_max_per_hour`) | outlet | 30/jam | 10–120 | Owner | ya |
| Izin per peran, termasuk `pos.discount.override`, `pos.payment.non_cash`, `pos.order.void`, `pos.order.refund` & `crm.redeem` (01-6, 04-5, 04-9, 08-11) | iam.role_permission | tenant | matriks bawaan BR-01-6; `pos.discount.override`, `pos.order.void` & `pos.order.refund` Owner/Manager; `pos.payment.non_cash` & `crm.redeem` Owner/Manager/Kasir | daftar izin terdaftar; peran `owner` tidak dapat dicabut izinnya | Fase 1: operator Seduhin lewat CLI `role:grant/revoke-permission` (CORE_IAM-011) atas permintaan Owner (editor peran ditunda) | ya |
| Batas diskon manual (04-5) | iam.role.manual_discount_limit_bp | tenant (per peran) | Owner/Manager 100%, lainnya 0% | 0–100% (0–10000 bp) | Fase 1: operator Seduhin lewat CLI `role:set-discount-limit` (CORE_IAM-011) atas permintaan Owner | ya |
| Preset alasan diskon manual (04-5, CORE_POS-008) | — (setelan ditunda; Fase 1 = default di FE) | tenant | Pelanggan tetap · Karyawan · Kompensasi keluhan · Tamu owner · Promo manual; kasir tetap boleh mengetik alasan | maks 10 preset, tiap `singleLineText(200, 3)` | Fase 1: belum dapat diubah (editor bersama editor peran B12) | ya |
| Masa berlaku persetujuan PIN atasan (04-5, CORE_IAM-012) | platform.platform_setting `auth.pin_override_ttl_seconds` | platform | 120 dtk: atasan memasukkan PIN di perangkat kasir tepat sebelum Bayar, 2 mnt cukup untuk menerima uang; jendela pendek membatasi penyalahgunaan token yang bocor (setara tiket login 60 dtk–5 mnt) | 60–300; luar rentang → default | Admin Seduhin | ya |
| Maks kuantitas per opsi modifier (02-3; add-on berulang, mis. 2× extra shot) | catalog.modifier_group.max_qty_per_option | tenant (per grup) | 1 (tanpa pengulangan) | 1–10 dan ≤ `max_select` | Owner/Manager ber-penugasan semua outlet (izin `catalog.manage`, lewat `modifier.csv` CORE_CATALOG-002) | ya |
| Produk kena PB1 (02-6) | catalog.product.taxable | tenant (per produk) | ya | ya/tidak | Owner/Manager ber-penugasan semua outlet (izin `catalog.manage`, lewat CSV CORE_CATALOG-002) | ya |
| Harga include PB1 (01-7) | pos.outlet_tax_settings.price_includes_tax | outlet | tidak (exclude) | ya/tidak | Owner | ya |
| Tarif PB1 (01-7) | pos.outlet_tax_settings.tax_bp | outlet | 10% | 0–10% (UU 1/2022) | Owner | ya |
| Tarif SC (01-7) | pos.outlet_tax_settings.sc_bp | outlet | 0% | 0–100% | Owner | ya |
| Dasar SC (01-7) | pos.outlet_tax_settings.sc_base | outlet | setelah diskon | setelah/sebelum diskon | Owner | ya |
| SC kena PB1 (01-7) | pos.outlet_tax_settings.tax_on_service_charge | outlet | ya | ya/tidak | Owner | ya |
| Pembulatan tunai (04-4, 04-16) | pos.outlet_tax_settings.cash_rounding_mode / _unit | outlet | nonaktif / 100 | nonaktif, ke bawah / 100, 500, 1.000; total < kelipatan tidak dibulatkan (BR-04-16) | Owner | ya |
| Metode bayar aktif (04-7, G1-5b) | pos.outlet_payment_method.is_active | outlet (per metode) | Tunai, QRIS statis, EDC aktif; GoFood/GrabFood/ShopeeFood nonaktif | aktif/nonaktif; Tunai selalu aktif (aturan sistem, jalur offline); QRIS dinamis hanya bila kunci terverifikasi | Owner | ya |
| Cetak otomatis (04-15) | device.print_route.auto_print | outlet (per route_key) | ya (`receipt`, `order_copy`, `shift_report`) | ya/tidak; `station:<id>` selalu ya (aturan sistem) | Owner/Manager | ya |
| Wajib no. referensi QRIS statis/EDC/agregator ojol (04-7) | pos.outlet_payment_method.requires_reference | outlet (per metode) | ya | ya/tidak; tidak berlaku untuk Tunai (aturan sistem) | Owner | ya |
| Kedaluwarsa QRIS dinamis (04-8) | pos.outlet_payment_method.qris_expiry_minutes | outlet (per metode) | 15 mnt | 15–60 | Owner | ya |
| Peringatan open bill lama (CORE_POS-009; tiga baris ini: default & rentang dari konstanta `OUTLET_POS_SETTINGS`, editor CORE_POS-014) | pos.outlet_pos_settings.open_bill_stale_warn_minutes | outlet | 120 mnt | 0–1.440 (0 = nonaktif) | Owner (`pos.settings.manage`) | ya |
| Batas hari refund setelah hari usaha order (04-9, CORE_POS-012) | pos.outlet_pos_settings.refund_max_days | outlet | 7 hari | 0–30 (0 = hanya hari usaha sama) | Owner (`pos.settings.manage`) | ya |
| Wajib no. referensi refund transfer manual (04-9, CORE_POS-012) | pos.outlet_pos_settings.refund_transfer_requires_reference | outlet | ya | ya/tidak | Owner (`pos.settings.manage`) | ya |
| Kas awal default (03-3) | shift.outlet_shift_settings.default_opening_float | outlet | Rp0 | Rp0–Rp100.000.000 | Owner (izin `shift.settings.manage`, CORE_SHIFT-002) | ya |
| Toleransi selisih kas (03-6) | shift.outlet_shift_settings.cash_variance_tolerance | outlet | Rp10.000 | Rp0–Rp100.000.000 | Owner | ya |
| Batas kas keluar tanpa persetujuan (03-7) | shift.outlet_shift_settings.cash_out_approval_limit | outlet | Rp100.000 | Rp0–Rp100.000.000 | Owner | ya |
| Hitung buta tutup shift (03-5) | shift.outlet_shift_settings.blind_close | outlet | ya | ya/tidak | Owner | ya |
| Jeda tutup hari otomatis (09-2) | shift.outlet_shift_settings.day_auto_close_delay_minutes | outlet | 60 mnt | 0–360 | Owner | ya |
| Jam tutup hari usaha (09-1) | iam.outlet.day_cutoff | outlet | 04:00 lokal | 00:00–12:00, berlaku hari usaha berikutnya | Owner | ya |
| Masa berlaku status habis (02-10) | catalog.outlet_price.sold_out_until | outlet (per varian) | sampai tutup hari | tutup hari / manual | Staf berizin `catalog.availability` | tidak (status operasional) |
| QR: cara bayar (04-13) | platform.outlet_module.config `payment_mode` (MOD_TABLE_QR) | outlet | di kasir | kasir / online / pilihan pelanggan (online butuh QRIS dinamis aktif) | Owner/Manager | ya |
| QR: wajib diterima staf (04-13) | platform.outlet_module.config `require_acceptance` | outlet | ya | ya/tidak | Owner/Manager | ya |
| QR: peringatan belum diterima (04-13) | platform.outlet_module.config `accept_warn_minutes` | outlet | 5 mnt | 1–29, < batal otomatis | Owner/Manager | ya |
| QR: batal otomatis (04-13) | platform.outlet_module.config `accept_timeout_minutes` | outlet | 10 mnt | 5–30 | Owner/Manager | ya |
| KDS: mode keluaran (05-2) | kds.station.output_mode | outlet (per stasiun) | `ticket` | `screen` / `ticket` / `both` | Manager | ya |
| KDS: ambang peringatan (05-6) | kds.station.warn_after_minutes | outlet (per stasiun) | 5 mnt | 1–59 | Manager | ya |
| KDS: ambang terlambat (05-6) | kds.station.late_after_minutes | outlet (per stasiun) | 10 mnt | 2–120, > peringatan | Manager | ya |
| Stok minimum `StockLow` [F2] (06-11) | inventory.stock_balance.min_qty | outlet (per bahan) | kosong (tanpa peringatan) | ≥0 `Qty` | Manager | ya |
| Termin bayar pemasok [F2] (07-7) | procurement.supplier.payment_term_days | tenant (per pemasok) | 0 hari (tunai) | 0–180 | Owner/Manager | ya |
| Rasio poin [F2] (08-3) | crm.loyalty_program.earn_rupiah_per_point | tenant | Rp10.000/poin | Rp1.000–Rp1.000.000 | Owner | ya |
| Kedaluwarsa poin [F2] (08-4) | crm.loyalty_program.point_expiry_months | tenant | 12 bln | 1–36; kosong = tidak kedaluwarsa | Owner | ya |
| Dasar tier [F2] (08-6) | crm.loyalty_program.tier_basis | tenant | belanja | belanja / poin | Owner | ya |
| Jendela tier [F2] (08-6) | crm.loyalty_program.tier_window_months | tenant | 12 bln | 3–24 | Owner | ya |

**Konstanta (aturan sistem, bukan setelan; diubah lewat ADR + test).** Parameter keamanan/integritas platform yang harus seragam:
| Konstanta | Nilai | Sumber |
|---|---|---|
| Umur token perangkat (`exp`) · rotasi saat login PIN online bila sisa umur < | 90 hari · 60 hari (`ver` tetap) | ADR-003 #10 |
| Masa simpan `idempotency_record` (replay > 30 hari dikenali dari `order.id`, order baru diberi `late_sync`) | 30 hari | ADR-003 #7 |
| Batas nomor nota usulan klien | `last_receipt_seq` < seq ≤ `last_receipt_seq` + 1.000 | ADR-003 #5 |
| Access token (PIN & backoffice) · tiket pilih tenant · tiket ganti sandi wajib | 15 mnt · 5 mnt · 5 mnt (tiket pengganti mewarisi `expires_at` tiket asal) | ARCH §5, CORE_IAM-005/006 |
| Token PIN override | sekali pakai (`iam.pin_override_grant`), `typ = pin_override` (tidak sah sebagai Bearer; access token tidak sah sebagai override), terikat tenant/outlet/perangkat/pelaku/izin/`maxBp` (hanya izin diskon); approver ≠ pelaku; masa berlaku = setelan `auth.pin_override_ttl_seconds`; tidak disimpan di audit, log, maupun respons idempotensi | CORE_IAM-012 |
| Persen diskon → Rupiah · cek batas peran | `floor(dasar × valueBp / 10000)` (fungsi murni kontrak pricing) · persen dicek dengan `valueBp ≤ batas`, bukan Rupiah hasil pembulatan | CORE_POS-008 |
| Lease klaim `print_job` · maks percobaan · polling cadangan | 60 dtk · 3 · 5 dtk | ADR-004 #5 |
| PIN staf | 6 digit; tolak digit sama semua & urutan naik/turun | BR-01-9, CORE_IAM-007 |
| Pangkat peran sistem (tindakan atas staf lain, `canActOn`) | Owner 3 · Manager 2 · Kasir/Barista/Pelayan 1; setara ditolak | CORE_IAM-002/007. Bukan setelan: anti-eskalasi (bila dapat diatur, peran setara/lebih rendah bisa membuka kunci atau mengubah akun di atasnya); praktik RBAC & POS umum (reset PIN hanya oleh pemilik/manajer) |
| Impor CSV katalog per file | ≤1 MB, ≤2.000 baris, satu transaksi | BR-02-13, CORE_CATALOG-002 |
| Nominal cepat tunai (F8) | Uang pas + kelipatan berikutnya dari 10.000/20.000/50.000/100.000 yang > total setelah pembulatan tunai (unik, maks 4 tombol) | FEATURES F8, CORE_POS-010 |
