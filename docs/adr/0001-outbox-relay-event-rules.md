# ADR-001 — Outbox, relay & aturan event antar modul
_2026-12-02 · Status: **Diterima** (dikoreksi supervisor, disetujui orchestrator) · Menutup K5, K12 (ROADMAP §5)
· Terkait: KEPUTUSAN §5, ARCHITECTURE §2/§5/§6/§7, PLATFORM-001 · Amandemen 1 (2026-12-04): hak schema `pgboss` per role_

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

## Amandemen 1 — 2026-12-04: hak schema `pgboss` per role (least-privilege)
_Usulan PM atas arahan orchestrator. Butir 1–5 berlaku (butir 3 diterima supervisor dengan ubahan, role `sys_boss` dikonfirmasi
orchestrator 2026-12-04; bootstrap oleh devops). Dasar: `platform/db/migrate.ts` (`PGBOSS_RELAY_GRANTS`), test M4 `rls-catalog.int.test.ts`,
kode `pg-boss@12.40.1` (`dist/plans.js`), versi exact di catalog `pnpm-workspace.yaml`._

| Role | Peran pg-boss | Hak di schema `pgboss` (selain ini tidak ada) |
|---|---|---|
| `sys_relay` | pengirim: `send(…, { db })` di transaksi relay | USAGE schema · SELECT `version`, `queue` · INSERT + SELECT(`id`) pada `job`, `job_common` (**berlaku**, diuji M4) |
| `app` | worker: `work`/`fetch`, `complete`, `fail`, retry, dead letter, heartbeat | USAGE schema · SELECT `version`, `queue` · SELECT, INSERT, UPDATE, DELETE pada `job`, `job_common` |
| pemilik schema (`sys_boss`, butir 3) | pasang/upgrade, `createQueue`, pemeliharaan (`supervise`), penjadwal (`schedule`) | pemilik |

1. **`sys_relay` tetap seperti sekarang.** `send` = `INSERT … RETURNING id`, jadi relay tidak bisa mengubah atau menghapus job yang ada.
2. **`app` sebagai worker.** `fetch`, `complete`, dan heartbeat memakai `UPDATE … RETURNING`. `fail`/retry/dead letter di pg-boss 12
   memakai `DELETE` lalu `INSERT` ulang dalam satu statement, jadi INSERT dan DELETE wajib ada. Tanpa TRUNCATE, REFERENCES, TRIGGER,
   dan CREATE di schema. Tanpa hak di `schedule`, `subscription`, `queue_stats`, `bam`, `instance`, `warning`, `job_dependency` (flow dan
   dependensi job tidak dipakai). **EXECUTE:** satu-satunya fungsi yang dipanggil worker adalah `pgboss.job_now()` (bawaan PUBLIC).
   pg-boss tidak membuat fungsi `SECURITY DEFINER`, jadi EXECUTE bawaan PUBLIC tidak menambah hak: `create_queue`/`job_table_run*`
   berjalan dengan hak pemanggil, dan `app` tidak punya CREATE. Payload job hanya id (§8), jadi baris job lintas tenant tidak membuka
   data bisnis. Schema `pgboss` tetap dikecualikan dari katalog RLS. Opsi instance `app` dan `sys_relay`: `migrate: false`,
   `supervise: false`, `schedule: false`, `registerInstance: false`, `persistQueueStats: false`.
3. **Pemeliharaan dan penjadwal berjalan sebagai pemilik schema** (berlaku). Yang butuh pemilik hanya REINDEX pemeliharaan (opsi
   `reindex`, bawaan true; REINDEX hanya oleh pemilik [5]) dan penjadwal (menulis `schedule` dan `version.cron_on`). Partisi
   `queue_stats` hanya dibuat bila `persistQueueStats: true` (bawaan mati, `boss.js`); semua instance menyetel `persistQueueStats: false`
   eksplisit. Keputusan: role login **`sys_boss`** (NOBYPASSRLS, tanpa hak di schema lain) memiliki schema `pgboss`, dibuat bootstrap
   devops (pola `sys_fn`, ADR-002).
   - **Keanggotaan (PG16):** `GRANT sys_boss TO migrator WITH INHERIT FALSE, SET TRUE`. `migrator` memasang/upgrade pg-boss dan
     memberi GRANT butir 1–2 lewat `SET ROLE sys_boss`.
   - **Migrasi instalasi yang ada** (kini dimiliki `migrator`): `ALTER SCHEMA pgboss OWNER TO sys_boss`, lalu `ALTER TABLE|SEQUENCE|
     FUNCTION|TYPE … OWNER TO sys_boss` per objek di schema `pgboss` (enumerasi `pg_class`/`pg_proc`/`pg_type`), idempoten. Bukan
     `REASSIGN OWNED BY migrator`, karena berlaku ke seluruh DB (ikut memindahkan tabel bisnis).
   - **Runtime:** satu instance pg-boss di proses API ber-koneksi `sys_boss` (login sendiri, atau koneksi `migrator` dengan
     `options=-c role=sys_boss`) dengan `supervise: true`, `schedule: true`, tanpa `work`. Kredensial `sys_boss` di env/secret
     terpisah dari `app`/`sys_relay`/`migrator`.
   _Alternatif ditolak:_ `app` sebagai pemilik `pgboss` (melanggar "app bukan owner"; `app` bisa DROP tabel job) · `migrator` di runtime
   (kredensial pemilik semua tabel bisnis ada di proses API) · pemeliharaan dimatikan + cron eksternal (job aktif milik worker yang crash
   tidak pernah kedaluwarsa, tabel job terus tumbuh, dan penjadwal tetap butuh hak tulis).
4. **Penegakan.** GRANT dijalankan ulang di `runMigrations` setelah setiap pasang/upgrade (idempoten). Test katalog M4 diperluas:
   hak `app` di `pgboss` persis seperti tabel di atas, tidak ada fungsi `SECURITY DEFINER` di `pgboss`, `app`/`sys_relay` tanpa CREATE,
   dan semua objek `pgboss` dimiliki `sys_boss`. Test integrasi `worker-grants` sebagai `app` membuktikan alur fetch → complete dan
   fail → retry → dead letter. Daftar hak di atas berasal dari pembacaan kode, jadi test ini yang mengesahkannya. Naik versi pg-boss
   wajib lulus kedua test. Queue dibuat tanpa `partition: true`, karena tabel queue berpartisi tidak tercakup GRANT.
5. **Kapan diterapkan:** di story relay (F1-PLT-2/3), sebelum worker pertama (handler `OutletCreated`, G1-4). Job terjadwal pertama
   (tutup hari BR-09-2, F1-SH-4) memakai penjadwal butir 3.

## Sumber
1. Spring Modulith, allowed dependencies & verifikasi tanpa siklus:
   https://docs.spring.io/spring-modulith/reference/fundamentals.html · https://docs.spring.io/spring-modulith/reference/verification.html
2. event-driven.io, *How Postgres sequences issues can impact your messaging guarantees*: https://event-driven.io/en/ordering_in_postgres_outbox/
3. AWS RDS PostgreSQL extensions (trusted extensions tanpa `rds_superuser`):
   https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.FeatureSupport.Extensions.html
4. pg-boss, opsi `db` pada `send()` dan adapter transaksi ORM:
   https://github.com/timgit/pg-boss/blob/master/docs/api/jobs.md · https://github.com/timgit/pg-boss/blob/master/docs/api/adapters.md
5. PostgreSQL 16, REINDEX (hanya pemilik tabel/indeks) dan CREATE TABLE … PARTITION OF:
   https://www.postgresql.org/docs/16/sql-reindex.html · https://www.postgresql.org/docs/16/sql-createtable.html
