# PLATFORM-006 — Relay outbox: `outbox.add` + publish `seq` (sisi terbit)
**Modul:** lapisan platform (`platform/outbox`) · **BP:** semua langkah yang memancarkan event (mis. BP-01.S2, BP-03.S2, BP-04.S6) · **Backlog:** F1-PLT-2
· **Estimasi:** ≤1 hari agen · **Status:** Approved (#17)
**Dependensi:** PLATFORM-001 (policy/GRANT `sys_relay`, uji atomik) · **Dibutuhkan oleh:** PLATFORM-007 (worker), PLATFORM-008 (SSE), G1-4
**Konteks (≤5):** `CLAUDE.md`, `adr/0001-outbox-relay-event-rules.md` (+Amandemen 1), `ARCHITECTURE.md` §5–6, `ERD.md` §4, `PLATFORM-001.md`.

**User story:** Sebagai sistem, setiap event yang ter-commit diberi nomor urut terbit yang tidak pernah melompati event yang commit
belakangan, agar handler dan layar realtime menerima semua event tepat sekali per handler tanpa ada yang terlewat.

## Aturan
- **Satu pintu tulis:** `outbox.add(tx, event, { outletId? })` di `platform/outbox` memvalidasi `{type, version, payload}` terhadap registry event di
  `packages/contracts/src/events/` (`type@version` → skema Zod + modul pemancar), mengisi `tenant_id`/`outlet_id` dari `TenantContext` tx,
  lalu menandai transaksi agar relay dibangunkan **setelah commit** (rollback = tidak membangunkan).
- **`outletId` eksplisit** hanya dipakai bila konteks tidak punya outlet (CLI `forOperator`, job `forJob`), mis. `OutletCreated` dan
  `OutletModuleEnabled`. Konteks punya outlet dan `outletId` berbeda → galat sebelum commit; sama → diterima. Outlet eksplisit tetap dibatasi
  RLS tenant (outlet tenant lain tidak bisa dirujuk karena pemanggil memperolehnya lewat `withTenant`). Tiga insert langsung yang ada
  (provisioning, buka shift, order tunai) dipindah ke `outbox.add`. Test sumber (pola `MINT_ALLOWED`) gagal bila `insert(outboxEvent)` ada di luar `platform/outbox/`.
- **Relay tunggal** di proses API, koneksi login `sys_relay` (pool sendiri, env `SYS_RELAY_DATABASE_URL`, nama yang sudah ada di `.env.example`). Per siklus, satu transaksi:
  `pg_try_advisory_xact_lock(<kunci relay>)` (gagal → lewati siklus) → ambil ≤100 event `seq IS NULL` urut `occurred_at, id` → isi
  `seq = nextval` berurutan + `published_at` → untuk setiap (event, handler terdaftar) `boss.send(<queue handler>, {eventId, tenantId},
  { db: <tx relay> })` → commit. Galat di langkah mana pun → rollback seluruh batch, dicoba siklus berikutnya.
- **Bangun:** antarmuka `RelayWaker` (`wake()` / `onWake(cb)`) dengan implementasi Fase 1 `node:events` in-process setelah commit (tanpa
  dependensi baru) + poll cadangan tiap `OUTBOX_POLL_MS` (env, bawaan 1000 ms). Saat API >1 instance, `RelayWaker` diganti implementasi
  LISTEN/NOTIFY tanpa mengubah pemanggil (ARCH §9). CLI di proses lain tidak bisa membangunkan relay; event-nya terbit lewat poll.
- **`seq` boleh bolong:** `nextval` yang terpakai di batch yang rollback tidak dipakai ulang. Jaminannya "tidak ada event terlewat", bukan
  "nomor tanpa celah"; konsumen (SSE, PLATFORM-008) tidak boleh menganggap `seq` berurutan tanpa celah.
- Setelah commit relay, batch yang terbit diteruskan in-process ke pelanggan `RelayPublished` (dipakai SSE PLATFORM-008, cache ModuleGuard PLATFORM-009).
- Registry handler (`event type@version` → nama queue) diisi modul lewat DI; tanpa handler, event tetap diberi `seq` (untuk SSE). Event
  versi yang tidak dikenal registry → relay tetap mengisi `seq`, mencatat galat, tidak mengirim job. Queue dibuat pemilik schema
  `pgboss` (PLATFORM-007); test story ini membuat queue uji di setup.
- Observabilitas: log `warn` bila event `pending` tertua > 30 dtk (aturan sistem).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** transaksi T1 (tenant A) menulis event E1 dan belum commit, lalu T2 (tenant B) menulis E2 dan commit **When** relay berjalan, kemudian T1 commit dan relay berjalan lagi **Then** E2 mendapat `seq` lebih kecil dari E1, keduanya `published_at` terisi, tidak ada `seq` ganda dan tidak ada event terlewat (nomor `seq` boleh bolong setelah batch rollback; kasus K12) | `relay.commit-order` |
| AC2 | **Given** dua relay aktif (dua koneksi `sys_relay`) **When** keduanya berjalan bersamaan atas 250 event **Then** setiap event tepat satu `seq` dan job per handler tepat satu (advisory lock); **Given** `boss.send` dipaksa gagal di event ke-3 **Then** batch rollback: `seq` 3 event pertama kosong lagi, 0 job | `relay.single-publisher`, `relay.atomic-batch` |
| AC3 | **Given** use case menulis event lalu transaksi rollback **Then** relay tidak dibangunkan dan tidak ada baris outbox; **Given** commit **Then** event terbit ≤1 dtk (p95, DB lokal) tanpa menunggu poll; **Given** CLI (proses lain) menulis event **Then** terbit ≤ `OUTBOX_POLL_MS` + 1 dtk | `outbox.add.wake` |
| AC4 | **Given** `outbox.add` dengan `type` tak terdaftar, `version` salah, atau payload melanggar skema **Then** galat sebelum commit, transaksi bisnis gagal (tidak ada event setengah jadi); test sumber gagal bila ada `insert(outboxEvent)` di luar `platform/outbox/` | `outbox.add.validation`, `outbox-writers.test.ts` |
| AC5 | **Isolasi tenant.** **Given** `withTenant(A)` **When** `outbox.add` **Then** `tenant_id` = A walau payload menyebut tenant lain (tenant tidak pernah dari payload); `sys_relay` tetap tanpa SELECT di `iam/pos/shift/catalog/device` (test katalog PLATFORM-001 lulus); job hanya membawa `{eventId, tenantId}` | `outbox.add.tenant`, `rls-catalog.int.test.ts` |
| AC6 | **Given** konteks `forOperator(A)` tanpa outlet **When** `outbox.add(tx, e, {outletId: SNP})` **Then** `outlet_id` = SNP; tanpa `outletId` → `outlet_id` kosong (level tenant). **Given** konteks token A·SNP **When** `outletId: KMG` **Then** galat, transaksi gagal; `outletId: SNP` → diterima. **Given** relay memakai `RelayWaker` palsu **Then** `wake()` dipanggil tepat sekali per commit dan tidak pada rollback | `outbox.add.outlet`, `relay.waker` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| `packages/contracts/src/events/registry.ts` | `EVENT_REGISTRY: Record<'Type@v', { schema: ZodType, emitter: ModuleCode \| 'platform' }>` berisi event yang sudah ada (`TenantProvisioned@1`, `ShiftOpened@1`, `OrderSubmitted@1`, `OrderPaid@1`) |
| `platform/outbox` | `outbox.add(tx, { type, version, payload }, { outletId? }) → { eventId }` · `RelayWaker { wake(); onWake(cb) }` (impl `node:events`) · `OutboxHandlerRegistry.register(typeAtVersion, queueName)` · `RelayPublished` (`{ seq, eventId, tenantId, outletId, type, version }[]`) |
| Job pg-boss | queue = nama handler (mis. `core-pos.outlet-defaults`), data `{ eventId, tenantId }` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.outbox_event | `app` INSERT lewat `outbox.add`; `sys_relay` SELECT + UPDATE `seq`/`published_at` | tenant |
| pgboss.job | `sys_relay` INSERT (Amandemen 1 butir 1, sudah berlaku) | — (tanpa data bisnis) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±295 baris non-test) | Registry event di contracts (±60), `outbox.add` + `outletId` eksplisit + penanda bangun pasca-commit di `withTenant` (±70), `RelayWaker` + relay + poll + lock (±125), registry handler + `RelayPublished` (±20), pindah 3 pemanggil (±20), test AC1–6 | `packages/contracts/src/events/`, `apps/api/src/platform/outbox/`, `apps/api/src/platform/tenancy/with-tenant.ts`, 3 file `application/` pemanggil |
| FE | — | — |
| DevOps (±20 baris) | `SYS_RELAY_DATABASE_URL` (login `sys_relay`; sudah ada di `.env.example`) di compose dan secret CI | `.env.example`, `infra/home-server/compose.yml`, `.github/` |

**Di luar scope:** worker/handler, `processed_event`, role `sys_boss`, pembuatan queue (PLATFORM-007); push SSE (PLATFORM-008); daftar pendengar
dan matrix (PLATFORM-009); pembersihan event lama.
