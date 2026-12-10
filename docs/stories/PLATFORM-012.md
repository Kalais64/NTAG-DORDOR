# PLATFORM-012 — Job pembersihan sesi kedaluwarsa (`iam.auth_session`) dan grant login (`platform.account_login_grant`)
**Modul:** lapisan platform (`platform/jobs`) + CORE_IAM (`iam.auth_session`) · **BP:** BP-03.S1, BP-01.S5 (pemeliharaan) · **Backlog:** F1-PLT-8
(P3, selama pilot) · **Estimasi:** ≤0,5 hari agen · **Status:** Draft (re-review)
**Dependensi:** PLATFORM-007 (worker `app`, penjadwal `sys_boss`, ADR-001 Amandemen 1),
PLATFORM-005 (`auth_session`), CORE_IAM-005 (`account_login_grant`), PLATFORM-011 (audit) · **Dibutuhkan oleh:** operasi pilot (tabel tidak tumbuh tanpa batas)
**Konteks (≤5):** `CLAUDE.md`, `adr/0001-outbox-relay-event-rules.md` (Amandemen 1), `adr/0002-security-definer-functions.md` (Adendum 3 B5d), `ERD.md` §4, `PLATFORM-005.md`.

**User story:** Sebagai operator Seduhin, saya ingin baris sesi dan tantangan/tiket login yang sudah mati dihapus otomatis tiap hari, agar
database server pilot tetap kecil tanpa menghapus data yang masih dibutuhkan sinkron offline.

## Aturan
- **Pola job pemeliharaan tanpa tenant (ditetapkan story ini; F1-PLT-7 memakai pola yang sama, PR yang merge lebih dulu membangun
  pembungkusnya):** antrean pemeliharaan tidak membawa tenant dan **tidak membuat `TenantContext`** — bukan `runOutboxJob`/`forJob`, tidak masuk
  `MINT_ALLOWED`. Handler di `platform/jobs/maintenance/` dibungkus `runMaintenanceJob(queue, fn)` (log, durasi, retry); setiap panggilan fungsi =
  satu statement autocommit di pool `app` tanpa `withTenant` (pola `AccountAuth` CORE_IAM-005, `platform/account/account-auth.ts`), dan fungsi
  menolak berjalan bila `current_setting('app.tenant_id', true)` terisi. Lintas tenant hanya di dalam fungsi `sys_fn` (policy `TO sys_fn`).
  `tenant-context-sources.test.ts` ditambah: fungsi `purge_*` hanya dipanggil dari `platform/jobs/maintenance/`, dan berkas di folder itu tidak
  memanggil `mintTenantContext`/`forJob`/`withTenant`. _Alasan:_ fan-out per tenant butuh enumerasi tenant lintas RLS (ditolak di F1-PLT-7);
  konteks palsu (UUID nol) ditolak `mintTenantContext`.
- **Jadwal:** instance `sys_boss` (`schedule: true`, `worker-host.ts`) saat bootstrap memanggil `schedule('maintenance.purge-auth', '15 3 * * *',
  {}, { tz: 'Asia/Jakarta' })` (upsert jadwal, idempoten); dikerjakan worker `app` (ADR-001 Amandemen 1). `run_id` = id job pg-boss (data jadwal
  statis, jadi bukan dari payload). Job idempoten: menjalankan dua kali berturut-turut hanya menghapus pada run pertama.
- **Dua fungsi `sys_fn`** (pemilik `sys_fn`, `search_path` terkunci, REVOKE PUBLIC, EXECUTE hanya `app`), masing-masing berbatas `batch`
  (konstanta 1.000, argumen fungsi) dan diulang job sampai mengembalikan 0:
  - `platform.purge_auth_sessions(batch int) → int`: menghapus **per family utuh**. Baris "mati" = `family_expires_at < now() − 30 hari`, atau
    `status = revoked` dengan `revoked_at < now() − 30 hari` (30 hari = konstanta keamanan, bukan setelan kafe). Fungsi memilih paling banyak
    `batch` **family** (`tenant_id`, `family_id`) yang **semua** barisnya mati (`GROUP BY … HAVING bool_and(mati)`), mengunci family itu (advisory
    lock yang sama dengan refresh, terurut `family_id`), lalu menghapus **semua** baris family tersebut; family yang masih punya satu baris belum
    mati tidak disentuh sama sekali, jadi tidak pernah ada family terpotong. Mengembalikan jumlah baris terhapus. 30 hari ≥ maksimum
    `auth.offline_pin_window_hours` (72 j) + `retire_drain_hours` (168 j), jadi baris yang masih dibaca sinkron offline (ADR-003 #9/#11) tidak ikut
    terhapus. Policy `DELETE TO sys_fn` memakai predikat baris "mati" (policy tidak bisa membaca tabelnya sendiri tanpa rekursi; keutuhan family
    dijamin fungsi + test); `app` tetap tanpa DELETE.
    Audit ringkas **satu baris per tenant yang tersentuh** di transaksi yang sama: `action` `auth_session.purge`, `actor_label` `job:purge-auth`,
    `outlet_id` kosong, `after` `{deleted, run_id}`; tenant tanpa baris terhapus tidak diaudit; tidak ada baris audit tanpa `tenant_id`.
  - `platform.purge_login_grants(batch int) → int`: `DELETE` baris `platform.account_login_grant` dengan `expires_at < now() − 1 hari`
    (terkonsumsi atau tidak). Tanpa audit (grant tanpa tenant, umur ≤5 mnt; Adendum 3 B5d).
- Log aplikasi per run: `run_id`, jumlah per fungsi, durasi. Gagal → retry pg-boss bawaan (3×), lalu dead letter + log `error`.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** tenant A: family F1 `family_expires_at` = now − 31 hari (3 baris), family F2 `revoked` 29 hari lalu, family F3 aktif; tenant B: family `revoked` 40 hari lalu (2 baris) **When** job berjalan **Then** F1 (3) dan B (2) terhapus, F2 & F3 utuh; 2 audit `auth_session.purge` (A `deleted 3`, B `deleted 2`) dengan `tenant_id` masing-masing; run kedua → 0 terhapus, tanpa audit baru. **Family utuh:** family F4 (A) dengan 2 baris `revoked` 31 hari lalu dan 1 baris `revoked` 29 hari lalu → tidak ada baris F4 yang terhapus; `batch=1` (family) dengan F1 3 baris → satu panggilan menghapus ketiganya | `purge-auth.sessions`, `purge-auth.family-whole` |
| AC2 | **Given** 5 grant: kedaluwarsa 2 hari lalu (terkonsumsi & tidak), kedaluwarsa 1 jam lalu, aktif **When** job **Then** hanya 2 yang kedaluwarsa >1 hari terhapus, tanpa audit. `batch=2` dengan 5 baris layak → job memanggil 3× sampai 0 | `purge-auth.grants`, `purge-auth.batching` |
| AC3 | **Keamanan & isolasi.** `app` langsung `DELETE FROM iam.auth_session` → ditolak; `sys_fn` menghapus baris yang belum layak lewat SQL lain → policy menolak (0 baris); fungsi: pemilik `sys_fn`, EXECUTE hanya `app`, `search_path` terkunci; dipanggil di dalam `withTenant(A)` → galat; dipanggil hanya dari `platform/jobs/maintenance/`, yang tidak membuat `TenantContext`; audit A tidak terlihat `withTenant(B)` | `rls-catalog.int.test.ts`, `purge-auth.security`, `tenant-context-sources.test.ts` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| Antrean pg-boss | `maintenance.purge-auth` · data jadwal `{}` (tanpa tenant; `run_id` = id job pg-boss) · cron `15 3 * * *` tz `Asia/Jakarta` |
| Pembungkus (`platform/jobs/maintenance/`) | `runMaintenanceJob(queue, (db: Db, runId) => Promise<Record<string, number>>)` — tanpa `TenantContext`, autocommit per panggilan fungsi |
| Fungsi SQL | `platform.purge_auth_sessions(p_batch int, p_run_id uuid) → int` (batch = jumlah family) · `platform.purge_login_grants(p_batch int) → int` |
| Action audit | `auth_session.purge` (`entityType` `tenant`, `writer: 'sys_fn'`, `after` wajib) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.auth_session | DELETE lewat fungsi (policy `TO sys_fn` sempit) | tenant |
| platform.account_login_grant | DELETE lewat fungsi | platform |
| platform.audit_log | tulis lewat fungsi (`writer sys_fn`) | tenant |
| pgboss (antrean + jadwal) | `sys_boss` membuat jadwal, `app` mengerjakan | platform |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±170 baris non-test) | Migrasi 2 fungsi + policy DELETE `sys_fn` + action audit (±75), `runMaintenanceJob` + handler + loop batch + log (±55), pendaftaran jadwal `sys_boss` (±15), test AC1–3 (+ 2 assertion baru di `tenant-context-sources.test.ts`, hanya menambah) | `apps/api/drizzle/`, `apps/api/src/platform/jobs/` (termasuk `maintenance/`, `worker-host.ts`), `apps/api/src/platform/audit/`, `apps/api/src/platform/tenancy/tenant-context-sources.test.ts` |
| DevOps (±10 baris) | Runbook: cek run terakhir & dead letter antrean `maintenance.purge-auth` | `infra/home-server/README.md` |
| QA | Penghapusan sesi yang masih dipakai sinkron offline, eskalasi lewat fungsi purge | `tests/security/` |

**Di luar scope:** pembersihan `idempotency_record` (F1-PLT-7), `outbox_event`/`processed_event` (story terpisah saat volume menuntut), arsip audit.
