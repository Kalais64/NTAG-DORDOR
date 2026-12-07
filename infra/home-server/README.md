# Server founder — uji coba & pilot

Topologi (`docs/KEPUTUSAN.md` §6): Ubuntu + Docker Compose (Postgres 16 + WAL-G, nanti API) →
Cloudflare Tunnel bernama (CLI, tanpa Zero Trust, tanpa port masuk) → `api.seduhin.biz.id`.
Frontend di Cloudflare Pages. Pindah ke VPS = salin repo + `.env` + disk backup, jalankan langkah yang sama.

| File                                                   | Fungsi                                                                                                       |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `compose.yml`, `postgres.Dockerfile`, `archive-wal.sh` | Postgres 16.16 + WAL-G 3.0.10 (checksum dikunci), archive WAL ke disk USB                                    |
| `../postgres/init/10-roles.sh`                         | Role `migrator` (owner), `app`/`sys_relay`/`sys_boss` (NOBYPASSRLS, bukan owner DB) — sama dengan lokal & CI |
| `scripts/bootstrap-ubuntu.sh`                          | Docker, cloudflared, rclone, ufw (deny incoming), unattended-upgrades, matikan sleep                         |
| `scripts/tunnel-setup.sh`                              | `cloudflared tunnel login/create/route dns` — **founder sendiri, mengubah DNS**                              |
| `scripts/backup-base.sh`                               | Harian: `wal-g backup-push`, retensi 7 full, `wal-verify`, cek archiver                                      |
| `scripts/backup-dump.sh`                               | Harian: `pg_dump -Fc` → USB → Google Drive (rclone `crypt`), retensi 14/30 hari                              |
| `scripts/restore-drill.sh`                             | Restore WAL-G **dan** dump dari Drive ke container sementara + verifikasi                                    |
| `crontab.example`                                      | Jadwal backup & drill                                                                                        |
| `RUNBOOK-DLQ.md`                                       | Cek job pg-boss di dead letter queue `<handler>.dlq`                                                         |

## Langkah sekali jalan (founder)

1. Ubuntu 24.04 LTS. `git clone` repo ke `/opt/seduhin`, lalu `infra/home-server/scripts/bootstrap-ubuntu.sh`, login ulang.
2. Disk USB: format **ext4**, mount permanen via `/etc/fstab` (UUID, opsi `nofail`) di `/mnt/seduhin-backup`, lalu
   `sudo touch /mnt/seduhin-backup/.seduhin-backup-disk && sudo install -d -o 999 -g 999 /mnt/seduhin-backup/walg`
   (999 = user `postgres` di image).
3. `cp .env.example .env && chmod 600 .env`, isi semua secret acak; simpan juga di password manager
   (terutama `WALG_LIBSODIUM_KEY` dan password rclone crypt — hilang = backup tidak bisa dibuka).
4. rclone + Google Drive dengan **OAuth client sendiri** (https://rclone.org/drive/#making-your-own-client-id):
   Google Cloud project → aktifkan Drive API → OAuth consent screen _External_, scope `drive.file`
   (rclone hanya melihat file buatannya) → **Publish app** (status _In production_; bila tetap _Testing_,
   token kedaluwarsa tiap 7 hari) → OAuth client _Desktop app_. `rclone config`: remote `gdrive`
   (client_id/secret tadi, scope `drive.file`), lalu remote `gdrive-crypt` tipe `crypt` → `gdrive:seduhin-backup`.
5. `docker compose --env-file .env up -d --build --wait postgres`
6. `scripts/tunnel-setup.sh` (login browser, buat tunnel, konfirmasi DNS), lalu `docker compose --env-file .env up -d cloudflared`.
7. `scripts/backup-base.sh && scripts/backup-dump.sh && scripts/restore-drill.sh` → **harus LULUS** sebelum data kafe nyata
   masuk. Pasang `crontab.example` (`sudo install -d -o $USER /var/log/seduhin`).

## Env layanan `api` (saat ditambahkan)

`DATABASE_URL` (`app`), `MIGRATOR_DATABASE_URL` (hanya langkah migrasi), `SYS_RELAY_DATABASE_URL` (`sys_relay`),
`SYS_BOSS_DATABASE_URL` (`sys_boss`), `OUTBOX_RELAY=on` (wajib di server; `off` hanya test/e2e), `OUTBOX_POLL_MS`,
`AUTH_JWT_KEYS` — arti & default di `.env.example` root. Host DB = `postgres` (jaringan `internal`), bukan `127.0.0.1`.

**Role baru di volume lama.** Skrip init Docker hanya jalan saat volume kosong. Setelah role ditambah (mis. `sys_boss`):
isi password-nya di `.env` → `docker compose --env-file .env up -d --wait postgres` (container dibuat ulang dengan env
baru, data tetap) → `docker compose --env-file .env exec postgres bash /docker-entrypoint-initdb.d/10-roles.sh` (idempoten).

## Catatan risiko

- Server di mesin pribadi tanpa SLA; kafe pilot diberi tahu (KEPUTUSAN §6). RPO ±1 menit (WAL-G) / 24 jam (Drive); RTO ±1 jam.
- Disk USB tercabut → archive WAL gagal, WAL menumpuk di `pg_wal`; `backup-base.sh` gagal keras (cek log harian).
- `pg_dump` wajib superuser `postgres`: role lain tunduk FORCE RLS sehingga dump-nya kosong.
- Postgres tidak membuka port ke host; akses admin lewat `docker compose exec postgres psql`.
