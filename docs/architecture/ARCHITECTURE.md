# Arsitektur — Modular Multi-Tenant Cafe ERP
_2026-12-02, diperbarui 2026-12-04 · status: final v1.4 (v1.4: runbook rotasi kunci JWT `kid` §5, hak `pgboss` per role ADR-001 Amandemen 1; ADR-001, model cetak K6; v1.2: cetak iPad, tepi core-shift → core-device, event aktivasi modul; v1.3: tepi core berarah, core-iam akar, pola `hasPermission`) · ringkasan keputusan: `docs/KEPUTUSAN.md`. Hosting uji coba: server founder + Cloudflare Tunnel (§6 KEPUTUSAN); topologi aplikasi sama di VPS maupun AWS._

## 1. Gaya: Modular Monolith, 1 deployable
Satu proses API (HTTP + SSE + worker) dan satu Postgres. Modul dipisah secara **kode dan skema DB**, bukan jaringan.
Pemisahan jadi service baru hanya bila ada pemicu nyata (lihat §9).

```mermaid
flowchart LR
  subgraph Klien
    S[apps/staff<br/>POS · KDS · Backoffice<br/>PWA]
    O[apps/order<br/>QR self-order]
  end
  CF[Cloudflare<br/>DNS · Pages · Tunnel · WAF] --> API
  S --> CF
  O --> CF
  subgraph VM[Server founder → VPS → AWS · Docker Compose]
    API[API NestJS<br/>HTTP + SSE + pg-boss worker]
    PG[(PostgreSQL 16<br/>WAL-G + pg_dump)]
  end
  API --> PG
  PAY[Midtrans/Xendit] -- webhook --> API
  API -. Sentry/pino .-> OBS[Observability]
```

## 2. Peta modul & aturan dependensi
```mermaid
flowchart TB
  subgraph CORE
    IAM[core-iam]
    CAT[core-catalog]
    POS[core-pos]
    SH[core-shift]
    DEV[core-device]
    REP[core-report]
  end
  CAT --> IAM
  SH --> IAM & DEV
  POS --> IAM & CAT & SH & DEV
  DEV -->|recordPosDevicePaired| IAM
  REP ==>|"view reporting.*"| POS & SH
  TQ[mod-table-qr] --> POS
  KDS[mod-kds] --> POS
  KDS --> DEV
  INV[mod-inventory] --> CAT
  PRC[mod-procurement] --> INV
  CRM[mod-crm] --> POS
  DLV[mod-delivery] --> POS
  ACC[mod-accounting] --> POS & INV
  ACC -. mendengar bila aktif .-> PRC
```
- **Dependensi modul = DAG berakar di core** (ADR-001). Tepi `-->` = **butuh aktif** (aktivasi ditolak bila induk nonaktif;
  boleh memanggil facade dan mendengar event induk). Tepi `-.->` = **mendengar bila aktif** (hanya mendengar event, tanpa
  syarat aktivasi). Tepi `==>` = core-report membaca view `reporting.*` milik modul sumber (bukan facade, bukan join).
  Gabungan tepi tidak boleh bersiklus. Core **tidak pernah** memanggil modul opsional.
- **Tepi antar modul inti** (core selalu aktif, jadi tepinya = izin memanggil facade, tidak memengaruhi aktivasi):
  core-catalog → core-iam; core-shift → core-iam (`outletClock`, `hasPermission`), core-device (`enqueuePrint`); core-pos → core-iam (`hasPermission`, `outletCode`),
  core-catalog (`variantsForSale`, `posMenu`), core-shift (`currentShift`, implementasi `ShiftTenderPort`), core-device (`nextReceiptSeq`,
  `enqueuePrint`); core-device → core-iam (`CoreIam.recordPosDevicePaired` / `revokeDeviceSessions` di transaksi pairing,
  BP-01.S6, story G1-3). Rincian: `docs/processes/README.md`.
- **core-iam adalah akar; tidak memanggil modul lain kecuali lewat port di `platform/`** (port + adapter yang didaftarkan
  lewat DI, mis. `DeviceStatusPort`, `TenantDefaultsPort`). Tepi balik ke core-iam dilarang; core-iam tidak mendengar event
  core-device (status outlet `setup → active` berubah lewat facade di transaksi yang sama).
- **Pola izin:** izin peran **dibaca ulang per request** lewat facade `CoreIam.hasPermission`, tidak
  disalin ke token atau cache modul lain; perubahan izin (CLI G1-11, audit) langsung berlaku pada request berikutnya.
- **Inversi bila core butuh data opsional:** modul opsional yang memanggil facade core (mis. mod-crm → `CorePos.applyDiscount(source, source_id)`; mod-kds → `CorePos.markLinesReady/Served`), atau core mendefinisikan *port* yang diimplementasi modul opsional dan didaftarkan saat aktif.
- **Menulis ke modul lain hanya lewat facade, di transaksi yang sama.** Mis. mod-procurement → `Inventory.receiveStock(tx)`
  (tidak ada event `GoodsReceived` ke inventory). Event hanya untuk reaksi sepanjang tepi: `StockLow`→procurement,
  `StockAdjusted`→accounting, event procurement→accounting (ACC⇢PRC).
- **Status KDS → TABLE_QR tetap lewat core:** mod-kds menandai siap via facade core-pos, core-pos memancarkan `OrderReady`/`OrderServed`, lalu table-qr/delivery mendengar event core. Saat KDS nonaktif, kasir menandai siap secara manual.
- Matrix modul + katalog event di `packages/contracts` **direncanakan di story F1-PLT-5** (belum ada di kode); test di sana
  gagal bila ada siklus atau pemancar→pendengar tanpa tepi. Wajib ada sebelum pendengar event lintas modul pertama; sampai
  saat itu tepi dijaga dependency-cruiser + review supervisor.
- **Sinkron (query):** panggil *facade* publik modul lain (`modules/<x>/index.ts`), mis. POS → `Catalog.priceFor(outlet, item)`.
- **Asinkron (efek samping):** domain event lewat outbox. Contoh: `OrderPaid` → tiket KDS, potong stok, poin CRM, jurnal.
- **Data:** setiap modul punya **Postgres schema sendiri** (`pos.*`, `catalog.*`, …). Tidak boleh join ke tabel modul lain; pengecualian: `core-report` membaca lewat **view `reporting.*`** yang dimiliki modul sumber.
- Ditegakkan oleh dependency-cruiser di CI (impor internal lintas modul = gagal).

## 3. Struktur di dalam modul (pragmatis, bukan DDD penuh)
```
modules/core-pos/
  index.ts          # facade publik + daftar event yang dipancarkan/didengar
  api/              # controller, mapping ke packages/contracts
  application/      # use case: CreateOrder, PayOrder, VoidOrder (transaksi + outbox di sini)
  domain/           # aturan murni TS tanpa I/O: total, state order; pajak/SC re-export dari contracts/pos/pricing  ← wajib diuji
  infra/            # schema Drizzle, repository, handler event
```
Modul CRUD sederhana (core-iam, core-catalog) boleh tanpa `domain/`. Modul berlogika uang/stok (pos, shift, inventory, accounting) **wajib** punya `domain/` yang diuji tanpa DB.

## 4. Multi-tenancy
| Level | Contoh tabel | Kolom kunci | Ditegakkan oleh |
|---|---|---|---|
| Platform | `platform.tenant`, `platform.outlet_module`, `platform.account`, `user_tenant_membership`, `pairing_code` | — | role `migrator` (DDL) / fungsi `SECURITY DEFINER` teraudit milik `sys_fn` (ADR-002) |
| Tenant (= Brand) | menu, resep, pelanggan, user | `tenant_id` | **RLS** (batas keamanan) |
| Outlet | order, shift, stok, meja, tiket KDS | `tenant_id`, `outlet_id` | RLS untuk tenant + **otorisasi app (CASL)** untuk outlet |
| Override | `catalog.outlet_price` | `tenant_id`, `outlet_id` | sama dengan Outlet |

- RLS = dinding antar brand (tidak bisa ditembus bug query). Akses antar outlet dalam satu brand = aturan RBAC di aplikasi, karena owner/area manager memang boleh lintas outlet.
- Aktivasi modul **per outlet**: `platform.outlet_module(outlet_id, module, enabled, config jsonb)`; mematikan modul induk ditolak bila turunannya aktif. Setiap perubahan diaudit dan memancarkan outbox `OutletModuleEnabled` / `OutletModuleDisabled` dalam transaksi yang sama (pendengar: cache ModuleGuard, snapshot POS, data awal modul secara idempoten); Fase 1 diubah operator lewat CLI (ADR-002 Adendum 2). `config` hanya untuk setelan tingkat modul; entitas yang dirujuk data lain (mis. `kds.station`) menjadi tabel milik modulnya.
- **Identitas:** akun login **global** (email unik di platform) + keanggotaan tenant (`user_tenant_membership`). Token hanya memuat tenant yang keanggotaannya terverifikasi; tenant tidak pernah diambil dari input pengguna.
  Sumber `TenantContext` di produksi hanya tiga: token, payload job, dan factory CLI operator `platform/provisioning`
  (tenantId baru dibuat server, ADR-002 Adendum 1; tenant yang sudah ada di-resolve server dari `--tenant-code`, Adendum 2). Seed & test memakai `forSeed()`, yang hanya boleh diimpor `src/seed`
  dan test (aturan wajib `CLAUDE.md`). Satu owner bisa mengelola beberapa brand dengan satu akun.
- **Pairing perangkat:** kode sekali pakai berumur pendek dibuat dari backoffice, di-resolve server lewat fungsi `SECURITY DEFINER` dengan rate limit. `tenant.code` sendiri tidak memberi akses. Konteks QR pelanggan berasal dari token meja yang ditandatangani server.
- **Transaksi tidak bisa dihapus:** role `app` tanpa GRANT DELETE pada order*, payment, refund*, shift, ledger, audit; koreksi lewat void/jurnal balik.

## 5. Alur request
```
Cloudflare → cloudflared (tunnel) → Fastify/Nest
  → AuthGuard        (JWT → ctx {tid, oid, role, did})
  → ModuleGuard      (@RequiresModule: outlet_module, cache 60 dtk, dibatalkan OutletModuleEnabled/Disabled)
  → PermissionGuard  (CASL: role × outlet × aksi)
  → Controller (validasi Zod) → UseCase
      → withTenant(ctx, tx => { repo…; outbox.add(event) })   // satu transaksi
  → setelah commit: emit in-process hanya membangunkan relay outbox
relay (advisory lock): isi outbox_event.seq + published_at → job pg-boss per handler + push SSE
```

**Runbook rotasi kunci JWT (`kid`):**
- Setiap token ditandatangani dengan header `kid`; verifikasi memilih kunci menurut `kid`, `kid` tak dikenal ditolak.
- Kunci di env/secret manager (`JWT_KEYS` aktif + sebelumnya), tidak pernah di repo atau image.
- **Terjadwal:** tambah kunci baru sebagai aktif; kunci lama tetap diterima untuk verifikasi selama ≥ TTL access token (15 mnt)
  + jendela refresh, lalu dihapus. Tanpa logout massal.
- **Darurat (kunci bocor):** terbitkan kunci baru, cabut `kid` lama seketika (access token-nya ditolak → klien
  dipaksa refresh); bila sesi ikut diragukan, cabut semua refresh token → login ulang. Catat di audit dan LOG insiden.

## 6. Event & job
```mermaid
sequenceDiagram
  participant POS as core-pos
  participant DB as Postgres
  participant W as pg-boss relay
  participant H as handler modul
  POS->>DB: BEGIN; insert order+payment; insert outbox_event(OrderPaid); COMMIT
  W->>DB: pg_try_advisory_lock; ambil outbox_event ter-commit belum terbit; isi seq + published_at
  W->>H: job (event_id, tenant_id): kds.createTicket / inventory.consume / crm.accrue / accounting.journal
  H->>DB: withTenant: baca ulang event; cek modul aktif untuk outlet; proses; insert processed_event(event_id, handler)
```
- Handler **idempoten** (`UNIQUE(event_id, handler)`); job hanya membawa id, handler membaca ulang data di `withTenant`.
- `sys_relay` hanya punya policy pada `outbox_event` (SELECT + UPDATE `seq`/`published_at`) dan INSERT job di `pgboss`,
  tanpa GRANT ke schema modul/bisnis. Isi `seq` + `boss.send({ db })` dalam satu transaksi. Detail & versi event: ADR-001.
- Handler melewati diri jika modulnya nonaktif di outlet itu, sehingga mengaktifkan modul tidak butuh deploy.
- Job terjadwal (EOD BP-09, retry webhook): fan-out 1 job per tenant lewat `list_active_tenants()`.

## 7. Realtime & offline
- **SSE** per outlet: `GET /outlets/:id/stream?since=<seq>`. Kursor = `outbox_event.seq`, nomor urut yang diberikan relay
  tunggal saat publish (bukan UUIDv7: urutan id ≠ urutan commit), jadi catch-up setelah putus tidak melewatkan event.
  Push terjadi saat relay publish. Heartbeat 25 dtk. Detail: ADR-001.
- **POS offline** (hanya `apps/staff` route `/pos`; cara lengkap: **ADR-003**, Diterima):
  1. **Local-first** untuk order tunai, online maupun offline: ditulis ke antrean Dexie (UUIDv7 = `Idempotency-Key` = `order.id`)
     lalu dikirim FIFO oleh satu pengirim per perangkat. Non-tunai, open bill, void/refund tetap langsung online.
  2. Snapshot outlet (menu, `outlet_tax_settings`+versi, staf, setelan `auth.*`, status shift, `lastReceiptSeq`) dari
     `GET /pos/snapshot` (ETag). Server menyimpan **riwayat snapshot** (milik core-catalog) untuk hitung ulang order versi lama.
  3. Nomor nota diusulkan klien (`lastReceiptSeq`+1); bentrok/di luar `last+1000` → server memakai urutan berikutnya + sufiks,
     flag `receipt_no_conflict`, nomor klien disimpan.
  4. Sinkron: server **menghitung ulang** harga (nilai resmi) dan **tidak pernah menolak** order lunas; selisih → flag
     `price_mismatch`, kedua nilai disimpan. Tanpa token PIN, token perangkat ditukar `POST /auth/device-sync` → `scope=pos.sync`
     (hanya `/pos/sync/{shift-open,order-cash,offline-log}`, diaudit + dibatasi laju).
  5. **Buka shift offline** boleh hanya bila status terakhir dari server = tidak ada shift terbuka; tumpang tindih
     diterima dengan flag `shift_overlap`; kas awal ditandai `opened_offline`. `business_day` tidak pernah dibuat
     klien: server meng-upsert dari `opened_at` + jam tutup hari.
  6. **PIN offline** hanya untuk staf yang login online di perangkat itu dalam `auth.offline_pin_window_hours` (default 24 j);
     verifier PBKDF2 lokal + lockout, PIN tidak disimpan.
  7. Saat offline dilarang: QRIS/non-tunai, void/refund, tutup shift, open bill. Tutup shift (online) membereskan `draft`
     lewat dialog pemulihan dulu, menunggu `pending` = 0; `needs_attention` jadi pengecualian yang disetujui (PIN + audit).
  8. Perangkat dicabut: **pensiun** (`retiring`, antrean dikuras ≤ `device.retire_drain_hours`) atau **dicuri** (`revoked` + `ver` naik → 401).
  9. PWA: `vite-plugin-pwa`, precache app shell, **tanpa cache `/api`**; CSP via `_headers`.
  10. Cetak offline: struk + salinan pesanan langsung ke printer yang tersambung (§7b).
  - Berlaku untuk F1-OFF setelah amandemen CORE_POS-002/CORE_IAM-001/ERD (DoR, ADR-003 Syarat). E1 tetap CORE_POS-002 kini.

## 7b. Perangkat, cetak, KDS, payment, pajak
- **`core-device`** (modul inti, bukan di dokumen awal): registri perangkat outlet (POS, layar KDS, Print Station),
  printer, dan **routing cetak** (struk → printer kasir; item kategori bar/dapur → printer stasiun).
- **Model cetak (K6):** dokumen cetak (struk, salinan pesanan, tiket) dibuat **fungsi murni di `packages/contracts`**,
  lalu dicetak lewat `PrinterAdapter` di `apps/staff`: `WebBluetooth` / `WebUSB` (Android Chrome), `AirPrint`
  (`window.print`, iPad, hanya dari ketukan di iPad itu), dan nanti `NativeBridge` (app iOS).
  - **Online:** server = sumber kebenaran. `print_job` ditulis dalam transaksi + event outbox, di-routing `core-device`,
    dikirim ke perangkat pencetak lewat SSE. Modul pemanggil (core-pos struk, core-shift laporan shift, mod-kds tiket) memakai
    facade `CoreDevice.enqueuePrint(tx, renderPayload)` dalam transaksinya; seluruh data cetak ada di `renderPayload`, jadi
    core-device hanya membaca `device.*` (rute, printer, `auto_print`) dan tidak pernah `pos.*`/`shift.*`.
  - **iPad + AirPrint bukan host job server.** Safari iOS memblokir `window.print()` tanpa gestur pengguna
    ([Apple Developer Forums](https://developer.apple.com/forums/thread/87624)), jadi cetak tanpa ketukan operator (struk
    `auto_print`, tiket stasiun, laporan shift, job dari perangkat lain) wajib lewat **Print Station Android** (BT/USB).
    Di iPad, `auto_print=ya` berarti tombol "Cetak" tampil setelah lunas lalu dialog AirPrint (+1–2 ketuk); core-device
    menolak rute `station:<id>` ke printer `airprint` (BR-04-15).
  - **Offline:** POS mencetak struk + salinan pesanan ke printer yang tersambung langsung (Android BT/USB, iPad AirPrint
    di LAN). Saat sinkron, server mencatat `print_job` `origin=offline_local` berstatus `printed` (tidak dicetak ulang),
    dan tiket KDS order itu diberi flag `late_sync`. iPad offline tanpa printer AirPrint **tidak bisa mencetak**.
  - **Web Bluetooth:** izin perangkat tidak dipulihkan otomatis setelah reload, jadi Print Station BT butuh 1 ketukan
    "Hubungkan" setelah halaman dimuat ulang; alternatif: printer USB lewat OTG (WebUSB). Wajib diuji di perangkat nyata.
- **`mod-kds`**: stasiun adalah entitas `kds.station` dengan `output_mode` = `screen` | `ticket` | `both`. Mode
  `ticket` membuat `print_job` lewat facade `CoreDevice.enqueuePrint`; mode `screen` memakai antrean SSE.
- **Payment** di `core-pos`: interface `PaymentProvider` (`createCharge`, `verifyWebhook`, `getStatus`).
  Implementasi: `ManualProvider` (tunai, QRIS statis, EDC kafe — dikonfirmasi kasir), `MidtransProvider`;
  `XenditProvider` menyusul. Kredensial per outlet (BYO-keys) dienkripsi di DB, tidak pernah dikirim ke klien.
- **Pajak/SC** di `packages/contracts/src/pos/pricing` (fungsi murni: tanpa I/O, `Date`, `Intl`, modul Node; dipakai
  server, layar POS, dan hitung offline), diekspor ulang `core-pos/domain`: dihitung dari `outlet_tax_settings`
  (`price_includes_tax`, `tax_bp`, `sc_bp`, `sc_base` = after_discount|before_discount, `tax_on_service_charge`,
  `cash_rounding_mode`, `cash_rounding_unit`), dibulatkan per nota. Diskon selalu mengurangi DPP PB1; PB1 atas SC
  proporsional terhadap bagian yang kena PB1. Perubahan setting tercatat di audit log dan hanya berlaku untuk order baru.
- **Tipe angka:** uang = `Rupiah` bigint; biaya per unit = `UnitCost` numeric(18,4) (mis. Rp18/ml), hasil qty×biaya
  dibulatkan ke Rupiah; kuantitas = numeric(14,4).
- **iPad offline**: mode offline hanya aktif bila PWA berjalan standalone (Home Screen) + `navigator.storage.persist()`;
  di tab Safari tampil banner pasang dan order hanya online (ADR-003 #17).

## 8. Struktur repo
```
apps/api/src/
  platform/   tenancy(withTenant) · auth · module-guard · outbox · jobs · sse · money · audit · config
  modules/    core-iam · core-catalog · core-pos · core-shift · core-report · core-device · mod-*
  drizzle/    migrasi SQL (termasuk policy RLS & GRANT)
apps/staff/   POS · KDS · Backoffice (route berbasis role & modul aktif, PWA scope /pos)
apps/order/   QR self-order (ringan, online-only)
packages/contracts/  skema Zod + `common/rupiah.ts` (satu-satunya `RUPIAH_MAX`) + dependency matrix + tipe event berversi
                     + fungsi murni pricing & dokumen cetak
packages/ui/         design tokens + komponen shadcn
```
Perubahan dari rencana awal: 3 frontend digabung jadi **2** (`staff`, `order`) supaya tim kecil hanya merawat satu build staf. `packages/db` dihapus: schema Drizzle tinggal di modul pemiliknya.

## 9. Kapan arsitektur berubah (pemicu, bukan jadwal)
| Pemicu | Langkah |
|---|---|
| API perlu >1 instance | Worker jadi proses terpisah (`WORKER_ENABLED`), fan-out SSE via LISTEN/NOTIFY |
| Laporan memperlambat transaksi | Read replica untuk `core-report` / `reporting.*` |
| Koneksi DB >100 | PgBouncer (session mode untuk listener) |
| Integrasi aggregator sering gagal/lambat | `mod-delivery` jadi service terpisah lebih dulu (batas I/O eksternal paling jelas) |
| Tenant enterprise minta isolasi fisik | Database terpisah per tenant tersebut (kode tetap sama karena semua lewat `withTenant`) |
