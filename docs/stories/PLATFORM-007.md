# PLATFORM-007 — Worker event: pg-boss `app`/`sys_boss`, `processed_event`, handler idempoten
**Modul:** lapisan platform (`platform/jobs`) · **BP:** BP-01.S2 (pendengar pertama `OutletCreated`), BP-05.S1, BP-09.S2 · **Backlog:** F1-PLT-3
· **Estimasi:** ≤1 hari agen · **Status:** Approved (#17)
**Dependensi:** PLATFORM-006 (relay, registry handler), role `sys_boss` di bootstrap (DevOps PR di story ini) · **Dibutuhkan oleh:** PLATFORM-009, G1-4, F1-PLT-7, job tutup hari
**Konteks (≤5):** `CLAUDE.md`, `adr/0001-outbox-relay-event-rules.md` (§7–8 + Amandemen 1), `ARCHITECTURE.md` §6, `ERD.md` §3–4, `PLATFORM-006.md`.

**User story:** Sebagai modul inti, saya mendaftarkan handler event yang dijalankan tepat sekali per event walau job dikirim ulang,
gagal, atau server restart, tanpa memberi worker hak di luar yang diperlukan.

## Aturan
- **Tiga instance pg-boss** (ADR-001 Amandemen 1): relay `sys_relay` (hanya `send`, PLATFORM-006) · worker `app` (`work`, tanpa
  `supervise/schedule/migrate`, `registerInstance: false`, `persistQueueStats: false`) · pemeliharaan `sys_boss` (login sendiri, `supervise: true`,
  `schedule: true`, tanpa `work`; membuat queue setiap handler terdaftar saat startup, tanpa `partition: true`).
- **Migrasi kepemilikan:** `ALTER SCHEMA pgboss OWNER TO sys_boss` + `ALTER TABLE|SEQUENCE|FUNCTION|TYPE … OWNER TO sys_boss` per objek
  (enumerasi katalog, idempoten; bukan `REASSIGN OWNED`). GRANT `app` persis tabel Amandemen 1 butir 2, dijalankan ulang di `runMigrations`
  lewat `SET ROLE sys_boss` setelah pasang/upgrade.
- **Pembungkus handler** (`@OutboxHandler({ event: 'Type@v', name, module })`): job `{eventId, tenantId}` → `withTenant(forJob(tenantId, handlerName))`
  (sumber `TenantContext` kedua; factory `forJob` di `platform/jobs`, masuk daftar `MINT_ALLOWED`) → baca ulang `outbox_event` lewat RLS
  (tidak ditemukan → **galat permanen**, tanpa tulis) → `INSERT processed_event (event_id, handler) ON CONFLICT DO NOTHING`; 0 baris = sudah
  diproses → selesai tanpa efek → jalankan handler dalam **transaksi yang sama**. Galat biasa → rollback (termasuk `processed_event`), pg-boss mengulang.
- **Galat permanen** (event tidak terbaca lewat RLS, payload gagal validasi skema registry, atau handler mengembalikan `PermanentError`):
  pembungkus menangkapnya dan menandai job **gagal tanpa retry** (langsung ke `<handler>.dlq`, log `error` + `eventId`, `handler`, alasan),
  bukan melempar ulang ke pg-boss yang akan mengulang 5×. Tidak ada tulisan ke tabel bisnis maupun `processed_event`.
- Retry: `retryLimit` 5, `retryBackoff` true, lalu dead letter queue `<handler>.dlq` (aturan sistem, bukan setelan kafe). Job di DLQ dicatat
  `error` di log dengan `eventId`, `handler`, tanpa payload.
- Story ini hanya menerima handler **modul inti** (selalu aktif); handler modul opsional + cek `outlet_module` ditambahkan PLATFORM-009.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** handler uji `core-pos.test-echo` untuk `ShiftOpened@1` **When** event terbit lewat relay lalu job yang sama dikirim 3× (termasuk dua worker paralel) **Then** efek handler tepat 1×, `processed_event` 1 baris `(event_id, handler)`; handler kedua pada event sama tetap jalan sendiri | `worker.idempotent` |
| AC2 | **Given** handler melempar galat 2× lalu berhasil **Then** dijalankan 3×, efek 1×, `processed_event` hanya dari percobaan sukses; **Given** galat terus **Then** setelah 5 retry job ada di `<handler>.dlq`, tanpa efek dan tanpa `processed_event`; **Given** handler mengembalikan `PermanentError` **Then** dijalankan 1× saja, job di DLQ, tanpa efek | `worker.retry-dlq`, `worker.permanent-error` |
| AC3 | **Isolasi tenant.** **Given** event milik A **When** job dikirim dengan `tenantId = B` (job dipalsukan) **Then** event tidak terbaca di `withTenant(B)`, handler tidak dijalankan, job langsung di `<handler>.dlq` setelah 1 percobaan (galat permanen, bukan 6 percobaan), 0 baris tertulis di A/B; tulisan handler dari job sah selalu ber-`tenant_id` event | `worker.tenant-isolation` |
| AC4 | **Given** katalog Postgres **Then** semua objek `pgboss` dimiliki `sys_boss`; hak `app` di `pgboss` persis tabel Amandemen 1; tidak ada fungsi `SECURITY DEFINER` di `pgboss`; `app`/`sys_relay` tanpa CREATE; `sys_boss` NOBYPASSRLS tanpa hak di schema lain. **When** login `app` **Then** alur fetch → complete dan fail → retry → dead letter berhasil | `rls-catalog.int.test.ts` (diperluas), `worker-grants.int.test.ts` |
| AC5 | **Given** API restart saat job aktif **Then** job kedaluwarsa dipulihkan pemeliharaan `sys_boss` dan selesai tepat 1×; startup gagal bila ada handler tanpa queue atau nama handler ganda | `worker.restart`, `app.bootstrap` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| Dekorator | `@OutboxHandler({ event: 'OutletCreated@1', name: 'core-pos.outlet-defaults', module: 'CORE_POS' })` pada `handle(tx, event)` |
| Factory | `forJob(tenantId: string, handler: string) → TenantContext` (hanya `platform/jobs`; label audit `job:<handler>`; `tenantId` ditolak konteks tenant → `PermanentError`) · kelas `PermanentError` (galat tanpa retry) |
| Env | `SYS_BOSS_DATABASE_URL` (login `sys_boss`), terpisah dari `app`/`sys_relay`/`migrator`; wajib kecuali `OUTBOX_WORKER=off` (default `on`; `off` hanya bersama `OUTBOX_RELAY=off`) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.processed_event (baru: migrasi + RLS + GRANT `app` SELECT/INSERT, tanpa UPDATE/DELETE) | tulis | tenant |
| platform.outbox_event | baca (RLS) | tenant |
| schema `pgboss` | pemilik `sys_boss`; `app` worker | — |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±280 baris non-test) | Migrasi `processed_event` + kepemilikan `pgboss` + GRANT (±90), tiga instance + pembuatan queue (±60), pembungkus + dekorator + `forJob` (±110), registry ke relay (±20), test AC1–5 | `apps/api/drizzle/`, `apps/api/src/platform/jobs/`, `apps/api/src/platform/db/migrate.ts`, `apps/api/src/platform/tenancy/` (daftar `MINT_ALLOWED`) |
| DevOps · PR 2 (±60 baris) | Role login `sys_boss` (NOBYPASSRLS) di `10-roles.sh` + `GRANT sys_boss TO migrator WITH INHERIT FALSE, SET TRUE`; `SYS_BOSS_DATABASE_URL` di env/compose/CI; runbook cek DLQ | `infra/postgres/init/`, `infra/home-server/`, `.env.example`, `.github/` |
| FE | — | — |

**Urutan merge:** PR 2 DevOps (role `sys_boss`) merge **sebelum** PR 1 BE, karena migrasi `ALTER … OWNER TO sys_boss` gagal bila role belum ada.

**Di luar scope:** handler bisnis pertama (G1-4), cek modul opsional (PLATFORM-009), job terjadwal (tutup hari, F1-PLT-7), UI/CLI baca DLQ.
