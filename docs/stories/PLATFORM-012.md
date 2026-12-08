# PLATFORM-012 — Job pembersihan sesi kedaluwarsa (`iam.auth_session`) dan grant login (`platform.account_login_grant`)
**Modul:** lapisan platform (`platform/jobs`) + CORE_IAM (`iam.auth_session`) · **BP:** BP-03.S1, BP-01.S5 (pemeliharaan) · **Backlog:** F1-PLT-8
(P3, selama pilot) · **Estimasi:** ≤0,5 hari agen · **Status:** Draft (review)
**Dependensi:** F1-PLT-7 (pola fungsi purge `sys_fn` + job terjadwal), PLATFORM-007 (worker `app`, penjadwal `sys_boss`, ADR-001 Amandemen 1),
PLATFORM-005 (`auth_session`), CORE_IAM-005 (`account_login_grant`), PLATFORM-011 (audit) · **Dibutuhkan oleh:** operasi pilot (tabel tidak tumbuh tanpa batas)
**Konteks (≤5):** `CLAUDE.md`, `adr/0001-outbox-relay-event-rules.md` (Amandemen 1), `adr/0002-security-definer-functions.md` (Adendum 3 B5d), `ERD.md` §4, `PLATFORM-005.md`.

**User story:** Sebagai operator Seduhin, saya ingin baris sesi dan tantangan/tiket login yang sudah mati dihapus otomatis tiap hari, agar
database server pilot tetap kecil tanpa menghapus data yang masih dibutuhkan sinkron offline.

## Aturan
- **Jadwal:** satu antrean pg-boss `maintenance.purge-auth`, dijadwalkan `sys_boss` (`schedule`, cron harian 03:15 Asia/Jakarta), dikerjakan
  worker `app` (ADR-001 Amandemen 1). Job idempoten: menjalankan dua kali berturut-turut hanya menghapus pada run pertama.
- **Dua fungsi `sys_fn`** (pola F1-PLT-7: pemilik `sys_fn`, `search_path` terkunci, REVOKE PUBLIC, EXECUTE hanya `app`, pemanggil hanya
  `platform/jobs/` — test sumber pola `MINT_ALLOWED`), masing-masing berbatas `batch` (default 1.000, argumen job, konstanta) dan diulang job
  sampai mengembalikan 0:
  - `platform.purge_auth_sessions(batch int) → int`: `DELETE` baris `iam.auth_session` yang **seluruh family-nya** mati lebih dari **30 hari**
    (konstanta keamanan, bukan setelan kafe): `family_expires_at < now() − 30 hari`, atau `status = revoked` dengan `revoked_at < now() − 30 hari`.
    30 hari ≥ maksimum `auth.offline_pin_window_hours` (72 j) + `retire_drain_hours` (168 j), jadi baris yang masih dibaca sinkron offline
    (ADR-003 #9/#11) tidak ikut terhapus. Policy `DELETE TO sys_fn` hanya dengan predikat yang sama; `app` tetap tanpa DELETE.
    Audit ringkas **satu baris per tenant yang tersentuh** di transaksi yang sama: `action` `auth_session.purge`, `actor_label` `job:purge-auth`,
    `outlet_id` kosong, `after` `{deleted, run_id}`; tenant tanpa baris terhapus tidak diaudit; tidak ada baris audit tanpa `tenant_id`.
  - `platform.purge_login_grants(batch int) → int`: `DELETE` baris `platform.account_login_grant` dengan `expires_at < now() − 1 hari`
    (terkonsumsi atau tidak). Tanpa audit (grant tanpa tenant, umur ≤5 mnt; Adendum 3 B5d).
- Log aplikasi per run: `run_id`, jumlah per fungsi, durasi. Gagal → retry pg-boss bawaan (3×), lalu dead letter + log `error`.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** tenant A: family F1 `family_expires_at` = now − 31 hari (3 baris), family F2 `revoked` 29 hari lalu, family F3 aktif; tenant B: family `revoked` 40 hari lalu (2 baris) **When** job berjalan **Then** F1 (3) dan B (2) terhapus, F2 & F3 utuh; 2 audit `auth_session.purge` (A `deleted 3`, B `deleted 2`) dengan `tenant_id` masing-masing; run kedua → 0 terhapus, tanpa audit baru | `purge-auth.sessions` |
| AC2 | **Given** 5 grant: kedaluwarsa 2 hari lalu (terkonsumsi & tidak), kedaluwarsa 1 jam lalu, aktif **When** job **Then** hanya 2 yang kedaluwarsa >1 hari terhapus, tanpa audit. `batch=2` dengan 5 baris layak → job memanggil 3× sampai 0 | `purge-auth.grants`, `purge-auth.batching` |
| AC3 | **Keamanan & isolasi.** `app` langsung `DELETE FROM iam.auth_session` → ditolak; `sys_fn` menghapus baris yang belum layak lewat SQL lain → policy menolak (0 baris); fungsi: pemilik `sys_fn`, EXECUTE hanya `app`, `search_path` terkunci; dipanggil hanya dari `platform/jobs/`; audit A tidak terlihat `withTenant(B)` | `rls-catalog.int.test.ts`, `purge-auth.security`, `tenant-context-sources.test.ts` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| Antrean pg-boss | `maintenance.purge-auth` · payload `{ runId: uuid }` (tanpa tenant) · cron `15 3 * * *` tz `Asia/Jakarta` |
| Fungsi SQL | `platform.purge_auth_sessions(p_batch int) → int` · `platform.purge_login_grants(p_batch int) → int` |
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
| BE · PR tunggal (±150 baris non-test) | Migrasi 2 fungsi + policy DELETE `sys_fn` + action audit (±70), handler job + loop batch + log (±40), pendaftaran jadwal (±15), test AC1–3 | `apps/api/drizzle/`, `apps/api/src/platform/jobs/`, `apps/api/src/platform/audit/` |
| DevOps (±10 baris) | Runbook: cek run terakhir & dead letter antrean `maintenance.purge-auth` | `infra/home-server/README.md` |
| QA | Penghapusan sesi yang masih dipakai sinkron offline, eskalasi lewat fungsi purge | `tests/security/` |

**Di luar scope:** pembersihan `idempotency_record` (F1-PLT-7), `outbox_event`/`processed_event` (story terpisah saat volume menuntut), arsip audit.
