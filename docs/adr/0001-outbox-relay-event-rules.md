# ADR-001 — Outbox, relay & aturan event antar modul
_2026-12-02 · Status: **Diterima** (dikoreksi supervisor, disetujui orchestrator) · Menutup K5, K12 (ROADMAP §5)
· Terkait: KEPUTUSAN §5, ARCHITECTURE §2/§5/§6/§7, PLATFORM-001_

## Konteks
- ARCH §2 melarang event mod→mod, tetapi katalog event BP (`processes/README.md`) memakai `GoodsReceived`→INVENTORY,
  `StockLow`→PROCUREMENT, `StockAdjusted`→ACCOUNTING, dan ACCOUNTING mendengar PROCUREMENT tanpa tepi di matrix (K5).
- Kursor SSE `?since=` memakai UUIDv7 outbox. Urutan id ≠ urutan commit, sehingga catch-up bisa melewatkan event yang
  commit belakangan dengan id lebih kecil (K12) [2].
- `sys_relay` (NOBYPASSRLS) perlu membaca outbox lintas tenant tanpa membuka tabel bisnis.
- Event dibaca handler yang bisa tertinggal versi (deploy bertahap, Fase 2–3).

## Keputusan
1. **Dependensi modul = DAG berakar di core.** Matrix di `packages/contracts` punya dua jenis tepi [1]:
   - `A → B` **butuh aktif**: A hanya bisa diaktifkan bila B aktif; A boleh memanggil facade B dan mendengar event B.
   - `A ⇢ B` **mendengar bila aktif**: A hanya mendengar event B, tanpa syarat aktivasi.
   Gabungan kedua jenis tepi tidak boleh membentuk siklus. Core tidak bergantung pada modul opsional.
2. **Menulis ke modul lain hanya lewat facade, di transaksi yang sama** (`tx` pemanggil). Event untuk reaksi, bukan untuk
   memerintah modul lain menulis datanya.
   - `GoodsReceived`→INVENTORY **dihapus**; PROCUREMENT memanggil `Inventory.receiveStock(tx, …)`.
   - Sah: `StockLow`→PROCUREMENT (PRC→INV), `StockAdjusted`→ACCOUNTING (ACC→INV), event PROCUREMENT→ACCOUNTING (ACC⇢PRC).
   - Status KDS→TABLE_QR tetap lewat core: `CorePos.markLinesReady` → `OrderReady`.
3. **Penegakan:** test di `packages/contracts` gagal bila matrix bersiklus atau ada pasangan pemancar→pendengar di
   katalog event tanpa tepi. Import internal tetap dijaga dependency-cruiser.
4. **Outbox:** ditulis dalam transaksi bisnis. `event_id` (UUIDv7) = kunci idempotensi (`UNIQUE(event_id, handler)`).
   Kolom baru `seq bigint` (NULL saat insert) + `published_at`.
5. **Relay tunggal:** satu relay memegang `pg_try_advisory_lock`, membaca event ter-commit yang belum terbit, mengisi `seq`
   (sequence) + `published_at`, lalu menerbitkan: job pg-boss per handler + **push SSE**. `@nestjs/event-emitter` setelah
   commit hanya **membangunkan** relay; poll berkala sebagai cadangan.
6. **SSE** `GET /outlets/:id/stream?since=<seq>`; versi katalog = integer `version` (bukan UUID).
7. **`sys_relay`:** policy RLS `TO sys_relay` **hanya** pada `outbox_event`: SELECT, dan UPDATE kolom `seq`/`published_at`
   (GRANT per kolom). Tanpa GRANT ke schema modul/bisnis; hak di schema `pgboss` hanya untuk INSERT job.
   Pengisian `seq`/`published_at` dan `boss.send(…, { db })` berjalan dalam **satu transaksi**: opsi `db` membuat
   insert job ikut commit/rollback bersama transaksi relay, sehingga crash tidak menghilangkan job [4].
8. **Job pg-boss hanya membawa id** (`event_id`, `tenant_id` sebagai konteks). Handler membaca ulang event/data di dalam
   `withTenant`, memeriksa modul aktif di outlet, lalu menulis `processed_event`.
9. **Versi event:** nama + versi (`OrderPaid.v1`), skema Zod per versi di contracts. Menambah field opsional = versi sama;
   perubahan tak kompatibel = versi baru, handler versi lama dipertahankan sampai tidak ada event versi lama tertunda.

## Alternatif ditolak
| Alternatif | Alasan ditolak |
|---|---|
| Larangan total event mod→mod (ARCH lama) | Core harus memancarkan ulang event F2–3 sehingga tahu modul opsional |
| `GoodsReceived` sebagai perintah tulis stok | Tidak atomik dengan penerimaan barang; stok tertinggal/ganda bila handler gagal |
| Kursor UUIDv7 / `bigserial` saat insert | Diberikan sebelum commit, jadi urutan ≠ urutan commit dan event bisa terlewat [2] |
| Filter `xid` + `pg_snapshot_xmin` [2] | Benar, tetapi lebih rumit; satu instance cukup dengan relay tunggal |
| Jendela tumpang tindih + dedup di klien | Logika rawan diulang di POS, KDS, dan order |
| `sys_relay` BYPASSRLS / `SECURITY DEFINER` luas | Melemahkan dinding tenant |
| LISTEN/NOTIFY sekarang | Ditunda sampai API >1 instance (ARCH §9) |

## Konsekuensi
- (+) Catch-up tanpa celah. Tepi lintas modul eksplisit di satu tempat. Fase 2–3 tidak perlu membongkar handler.
- (−) Relay tunggal membatasi throughput dan menambah satu langkah sebelum push. Dengan >1 instance, advisory lock
  tetap menjamin satu relay aktif. LISTEN/NOTIFY menyusul sesuai §9.
- Portabilitas: advisory lock, sequence, policy, dan GRANT per kolom dibuat oleh `migrator` tanpa superuser, sehingga
  jalan juga di RDS [3].
- Tindak lanjut: BA (README event, ERD `outbox_event.seq` + `version` katalog, PLATFORM-001 policy relay), BE (test matrix,
  migrasi), devops (DoD migrasi tanpa superuser).

## Sumber
1. Spring Modulith, allowed dependencies & verifikasi tanpa siklus:
   https://docs.spring.io/spring-modulith/reference/fundamentals.html · https://docs.spring.io/spring-modulith/reference/verification.html
2. event-driven.io, *How Postgres sequences issues can impact your messaging guarantees*: https://event-driven.io/en/ordering_in_postgres_outbox/
3. AWS RDS PostgreSQL extensions (trusted extensions tanpa `rds_superuser`):
   https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.FeatureSupport.Extensions.html
4. pg-boss, opsi `db` pada `send()` dan adapter transaksi ORM:
   https://github.com/timgit/pg-boss/blob/master/docs/api/jobs.md · https://github.com/timgit/pg-boss/blob/master/docs/api/adapters.md
