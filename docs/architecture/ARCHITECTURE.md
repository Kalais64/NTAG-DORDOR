# Arsitektur — Modular Multi-Tenant Cafe ERP
_2026-12-01 · status: final v1 · ringkasan keputusan: `docs/KEPUTUSAN.md`. Hosting uji coba: server founder + Cloudflare Tunnel (§4 KEPUTUSAN); topologi aplikasi sama di VPS maupun AWS._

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
    IAM[core-iam] --- CAT[core-catalog] --- POS[core-pos] --- SH[core-shift] --- REP[core-report]
    DEV[core-device]
  end
  POS --> DEV
  TQ[mod-table-qr] --> POS
  KDS[mod-kds] --> POS
  KDS --> DEV
  INV[mod-inventory] --> CAT
  PRC[mod-procurement] --> INV
  CRM[mod-crm] --> POS
  DLV[mod-delivery] --> POS
  ACC[mod-accounting] --> POS & INV
```
- **Arah dependensi hanya `mod-* → core-*`** (dan sesuai matrix dokumen). Core **tidak pernah** memanggil modul opsional; core memancarkan event, modul opsional berlangganan.
- **Inversi bila core butuh data opsional:** modul opsional yang memanggil facade core (mis. mod-crm → `CorePos.applyDiscount(source, source_id)`; mod-kds → `CorePos.markLinesReady/Served`), atau core mendefinisikan *port* yang diimplementasi modul opsional dan didaftarkan saat aktif.
- **Tidak ada event mod → mod.** Status lintas modul diangkat lewat core: mod-kds menandai siap via facade core-pos, core-pos memancarkan `OrderReady`/`OrderServed`, lalu table-qr/delivery mendengar event core. Saat KDS nonaktif, kasir menandai siap secara manual.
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
| Platform | `platform.tenant`, `platform.outlet_module`, `platform.account`, `user_tenant_membership`, `pairing_code` | — | role `migrator` / fungsi `SECURITY DEFINER` teraudit |
| Tenant (= Brand) | menu, resep, pelanggan, user | `tenant_id` | **RLS** (batas keamanan) |
| Outlet | order, shift, stok, meja, tiket KDS | `tenant_id`, `outlet_id` | RLS untuk tenant + **otorisasi app (CASL)** untuk outlet |
| Override | `catalog.outlet_price` | `tenant_id`, `outlet_id` | sama dengan Outlet |

- RLS = dinding antar brand (tidak bisa ditembus bug query). Akses antar outlet dalam satu brand = aturan RBAC di aplikasi, karena owner/area manager memang boleh lintas outlet.
- Aktivasi modul **per outlet**: `platform.outlet_module(outlet_id, module, enabled, config jsonb)`; mematikan modul induk ditolak bila turunannya aktif. `config` hanya untuk setelan tingkat modul; entitas yang dirujuk data lain (mis. `kds.station`) menjadi tabel milik modulnya.
- **Identitas:** akun login **global** (email unik di platform) + keanggotaan tenant (`user_tenant_membership`). Token hanya memuat tenant yang keanggotaannya terverifikasi; tenant tidak pernah diambil dari input pengguna. Satu owner bisa mengelola beberapa brand dengan satu akun.
- **Pairing perangkat:** kode sekali pakai berumur pendek dibuat dari backoffice, di-resolve server lewat fungsi `SECURITY DEFINER` dengan rate limit. `tenant.code` sendiri tidak memberi akses. Konteks QR pelanggan berasal dari token meja yang ditandatangani server.
- **Transaksi tidak bisa dihapus:** role `app` tanpa GRANT DELETE pada order*, payment, refund*, shift, ledger, audit; koreksi lewat void/jurnal balik.

## 5. Alur request
```
Cloudflare → cloudflared (tunnel) → Fastify/Nest
  → AuthGuard        (JWT → ctx {tid, oid, role, did})
  → ModuleGuard      (@RequiresModule: outlet_module, cache 60 dtk)
  → PermissionGuard  (CASL: role × outlet × aksi)
  → Controller (validasi Zod) → UseCase
      → withTenant(ctx, tx => { repo…; outbox.add(event) })   // satu transaksi
  → setelah commit: emit in-process → push SSE
```

## 6. Event & job
```mermaid
sequenceDiagram
  participant POS as core-pos
  participant DB as Postgres
  participant W as pg-boss relay
  participant H as handler modul
  POS->>DB: BEGIN; insert order+payment; insert outbox_event(OrderPaid); COMMIT
  W->>DB: ambil outbox_event belum terkirim
  W->>H: kds.createTicket / inventory.consume / crm.accrue / accounting.journal
  H->>DB: cek modul aktif untuk outlet; proses; insert processed_event(event_id, handler)
```
- Handler **idempoten** (`UNIQUE(event_id, handler)`), membawa `tenant_id`/`outlet_id`, jalan di `withTenant`.
- Handler melewati diri jika modulnya nonaktif di outlet itu, sehingga mengaktifkan modul tidak butuh deploy.
- Job terjadwal (EOD BP-09, retry webhook): fan-out 1 job per tenant lewat `list_active_tenants()`.

## 7. Realtime & offline
- **SSE** per outlet: `GET /outlets/:id/stream?since=<event_id>`. Kursor = id `outbox_event` (UUIDv7, urut waktu), jadi catch-up setelah putus koneksi tinggal membaca outbox. Heartbeat 25 dtk.
- **POS offline** (hanya `apps/staff` route `/pos`):
  1. Snapshot katalog + konfigurasi outlet berversi disimpan di IndexedDB.
  2. Order + bayar tunai ditulis ke antrean lokal dengan UUIDv7; nomor struk `OUTLET-DEVICE-seq`. Server menyimpan
     `device.last_receipt_seq` dan mengirimnya saat login; bila storage terhapus dan nomor bentrok, server menambah
     sufiks + flag `receipt_no_conflict` (tidak menolak order).
  3. Sinkron: `POST /pos/orders` dengan `Idempotency-Key`; server **tidak pernah menolak** order yang sudah dibayar, selisih harga/stok minus diberi flag.
  4. **Buka shift offline** boleh hanya bila status terakhir dari server = tidak ada shift terbuka; tumpang tindih
     diterima dengan flag `shift_overlap`; kas awal ditandai `opened_offline`. `business_day` tidak pernah dibuat
     klien: server meng-upsert dari `opened_at` + jam tutup hari.
  5. **PIN offline** hanya untuk staf yang login online di perangkat itu ≤24 jam terakhir (verifier PIN lokal + lockout).
  6. Saat offline dilarang: QRIS/non-tunai, void/refund, tutup shift.

## 7b. Perangkat, cetak, KDS, payment, pajak
- **`core-device`** (modul inti, bukan di dokumen awal): registri perangkat outlet (POS, layar KDS, Print Station),
  printer, dan **routing cetak** (struk → printer kasir; item kategori bar/dapur → printer stasiun).
  Cetak = `print_job` yang ditulis dalam transaksi + event outbox. Klien mengambil job lewat SSE dan mencetak dengan
  `PrinterAdapter` di `apps/staff`: `WebBluetooth` / `WebUSB` (Android Chrome), `AirPrint` (`window.print`, iPad),
  dan nanti `NativeBridge` (app iOS). iPad tanpa printer AirPrint menyerahkan job ke Print Station Android.
- **`mod-kds`**: stasiun adalah entitas `kds.station` dengan `output_mode` = `screen` | `ticket` | `both`. Mode
  `ticket` membuat `print_job` lewat facade `core-device`; mode `screen` memakai antrean SSE.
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
- **iPad offline**: PWA wajib terpasang di Home Screen + `navigator.storage.persist()`; tanpa itu antrean
  offline bisa dihapus Safari.

## 8. Struktur repo
```
apps/api/src/
  platform/   tenancy(withTenant) · auth · module-guard · outbox · jobs · sse · money · audit · config
  modules/    core-iam · core-catalog · core-pos · core-shift · core-report · core-device · mod-*
  drizzle/    migrasi SQL (termasuk policy RLS & GRANT)
apps/staff/   POS · KDS · Backoffice (route berbasis role & modul aktif, PWA scope /pos)
apps/order/   QR self-order (ringan, online-only)
packages/contracts/  skema Zod + daftar modul & dependency matrix + tipe event + fungsi murni pricing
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
