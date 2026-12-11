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
`SYS_BOSS_DATABASE_URL` (`sys_boss`), `OUTBOX_RELAY=on` + `OUTBOX_WORKER=on` (wajib di server; `off` hanya test/e2e),
`OUTBOX_POLL_MS`, `AUTH_JWT_KEYS`, `LOGIN_LOG_HMAC_KEY` (CORE_IAM-005) — arti, default & cara generate di `.env.example`
root (CI memeriksa setiap env di `api-config.ts` terdokumentasi di sana). Host DB = `postgres` (jaringan `internal`),
bukan `127.0.0.1`. Secret (`AUTH_JWT_KEYS`, `LOGIN_LOG_HMAC_KEY`) dibuat per lingkungan, tidak pernah disalin dari dev.

**Role baru di volume lama.** Skrip init Docker hanya jalan saat volume kosong. Setelah role ditambah (mis. `sys_boss`):
isi password-nya di `.env` → `docker compose --env-file .env up -d --wait postgres` (container dibuat ulang dengan env
baru, data tetap) → `docker compose --env-file .env exec postgres bash /docker-entrypoint-initdb.d/10-roles.sh` (idempoten).

## CLI operator (onboarding, sinkron izin, modul outlet)

CLI operator di image API (`PLATFORM-004`, `CORE_IAM-002`, `CORE_IAM-004`, `PLATFORM-010`), tanpa endpoint HTTP, memakai
`DATABASE_URL` (role `app`). Sebelum layanan `api` ada di compose, jalankan dari checkout:
`cd apps/api && pnpm build && node --env-file=../../.env dist/cli.js …`.

```bash
cli() { docker compose --env-file .env exec -T api node dist/cli.js "$@"; }

# 1. Onboarding kafe & outlet baru
cli provision:tenant --code KOPC --name "Kopi C" --owner-email owner@kopic.id --owner-name Citra --note "pilot #1"
cli outlet:create --tenant-code KOPC --code SNP --name "Kopi C Senopati" --note "onboarding pilot #1"
#    opsional: --timezone Asia/Jakarta|Asia/Makassar|Asia/Jayapura  --day-cutoff 04:00 (00:00–12:00)
#              --npwpd …  --receipt-header …  --receipt-footer …

# 2. Sinkron izin bawaan peran sistem (jalankan per tenant setelah deploy image rilis yang menambah izin (sesudah `db:migrate`); izin baru datang dari registry modul di image rilis)
cli roles:sync --tenant-code KOPC --note "rilis izin baru"

# 3. Kelola modul opsional per outlet (tersedia saat ini: MOD_TABLE_QR, MOD_KDS)
cli module:list --tenant-code KOPC
cli module:list --tenant-code KOPC --outlet-code SNP
cli module:enable --tenant-code KOPC --outlet-code SNP --module MOD_KDS --note "aktivasi atas permintaan owner"
cli module:disable --tenant-code KOPC --outlet-code SNP --module MOD_KDS --note "nonaktif atas permintaan owner"

# 4. Reset kata sandi akun (CORE_IAM-008) — hanya setelah verifikasi peminta (lihat "Reset kata sandi" di bawah)
cli account:reset-password --tenant-code KOPC --email owner@kopic.id --note "permintaan Owner via WA 7/12, telepon balik OK"
#    akun yang juga anggota brand lain ditolak MULTI_TENANT_ACCOUNT; ulangi dengan --multi-tenant-ack (sandi berlaku di semua brand)
```

| Exit | Arti                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Tindakan                                                                                                                 |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 0    | stdout satu baris JSON `ok:true`: `tenantId`/`outletId` (outlet `status:"setup"`) · `added:[]` (`roles:sync`) · `outlets:[…]` (`module:list`) · `changed,enabled,outletModuleId?` (`module:enable\|disable`)                                                                                                                                                                                                                                                            | lanjut pairing POS + kasir (outlet → `active`), atau verifikasi keluaran JSON                                            |
| 1    | ditolak, **teraudit**: `RATE_LIMITED`, `VALIDATION`, `TENANT_CONFLICT` (tenant) · `NOT_FOUND`, `TENANT_INACTIVE`, `OUTLET_QUOTA_EXCEEDED`, `OUTLET_CODE_TAKEN`, `RATE_LIMITED` (outlet) · `NOT_FOUND`, `RATE_LIMITED` (`roles:sync`) · `MODULE_UNAVAILABLE`, `MODULE_DEPENDENCY_MISSING`, `MODULE_HAS_DEPENDENTS`, `OUTLET_CLOSED`, `OUTLET_NOT_FOUND`, `NOT_FOUND`, `RATE_LIMITED` (`module:*`; `OUTLET_NOT_FOUND` pada `module:list` hanya teraudit `tenant.resolve`) | perbaiki data / urutan dependensi / kuota langganan; jangan diulang membabi buta (rate-limit `cli.resolve_max_per_hour`) |
| 2    | argumen salah (kode `[A-Z]{2,6}`, zona di luar WIB/WITA/WIT, `--note` kosong/>200, kode modul tak dikenal) atau `DATABASE_URL` kosong; tanpa transaksi & audit                                                                                                                                                                                                                                                                                                          | perbaiki argumen atau env                                                                                                |
| 3    | galat teknis, transaksi dibatalkan (rollback)                                                                                                                                                                                                                                                                                                                                                                                                                           | cek log/DB, ulangi setelah penyebab diperbaiki                                                                           |

**Aturan operasional CLI:**

- **`provision:tenant`:** `tempPassword` muncul **sekali** di stdout — serahkan ke Owner lewat kanal privat; jangan `tee` ke file/log.
- **`roles:sync` (CORE_IAM-002):** menerapkan izin baru dari registry modul ke peran sistem (`owner`, `manager`, `kasir`, `barista`, `pelayan`) lewat buku append-only `iam.role_default_grant`; izin yang pernah dicabut operator **tidak** dikembalikan. Idempoten: jalan ulang mengembalikan `added:[]` tanpa audit `iam.role_defaults_synced` (resolve kode tenant tetap teraudit `tenant.resolve`); penambahan menulis audit `iam.role_defaults_synced`.
- **`module:enable|disable|list` (PLATFORM-010):** modul inti selalu aktif (`module:enable|disable` dengan kode modul inti ditolak `MODULE_UNAVAILABLE`, exit 1, tetap diaudit); modul Fase 2–3 (`MOD_INVENTORY`, dst.) ditolak `MODULE_UNAVAILABLE`. Aktivasi mematuhi Module Dependency Matrix (`requires` harus aktif dulu; penonaktifan ditolak bila masih ada modul aktif yang `requires`). Aktivasi pertama mengisi `config` bawaan; nonaktif/aktif ulang menjaga `config` dan data modul (BR-01-4). Sudah dalam keadaan diminta → exit 0 `changed:false` (diaudit, tanpa event). Perubahan status menulis audit `module.enable`/`module.disable` dan event `OutletModuleEnabled@1`/`OutletModuleDisabled@1` → cache `ModuleGuard` segar ≤ `OUTBOX_POLL_MS` + 1 dtk hanya di instance API yang menjalankan relay; instance lain menunggu TTL `MODULE_CACHE_TTL_MS` (60 dtk). Klien staff **belum** memuat ulang modul otomatis (FE PLATFORM-010 AC6 belum dikerjakan): operator minta staff me-reload halaman setelah perubahan. `module:list` baca saja (hanya audit `tenant.resolve`).
- **Reset kata sandi (`account:reset-password`, CORE_IAM-008):**
  1. **Verifikasi peminta di luar sistem:** jangan pernah reset atas pesan WA/email saja. Telepon balik ke nomor Owner yang tercatat
     saat onboarding (bukan nomor pengirim pesan); bila tidak cocok/tidak terjangkau → tolak. Catat hasil verifikasi di `--note`.
  2. Jalankan perintah #4. Exit 0 → stdout `{"ok":true,"tempPassword":"…"}` **sekali**; jangan `tee`/salin ke log, tiket, atau grup.
     Exit 1: `NOT_FOUND` (email bukan anggota aktif tenant itu), `MULTI_TENANT_ACCOUNT` (lihat `otherTenantCount`; ack hanya bila
     Owner paham sandi berlaku di semua brand), `RATE_LIMITED` (`cli.password_reset_max_per_hour`, default 10/tenant/jam).
  3. Serahkan sandi sementara lewat **kanal terpisah** dari permintaan (mis. suara di telepon balik, bukan balasan WA yang sama).
     Owner wajib mengganti sandi saat login berikutnya; semua sesi backoffice akun itu di tenant ini langsung dicabut, sesi di brand
     lain mati saat refresh berikutnya. PIN tidak berubah (reset PIN lewat backoffice).
  4. **"Owner tidak bisa login berulang"** padahal sandi benar → kemungkinan email dikunci berulang oleh penyerang. Reset juga
     membuka kunci login. Sebelum/sesudah reset cek log `auth.login_failed` untuk email itu (email tidak dicatat polos, cari HMAC-nya):
     `h=$(printf %s owner@kopic.id | openssl dgst -sha256 -mac HMAC -macopt hexkey:"$(printf %s "$LOGIN_LOG_HMAC_KEY" | base64 -d | xxd -p -c 256)" | awk '{print $NF}')`
     lalu `docker compose logs api | grep auth.login_failed | grep "$h"` → lihat IP & frekuensi; IP asing berulang → blokir di
     Cloudflare (WAF rule) dan laporkan ke qa-security.
- **Keamanan & konkurensi:** `--tenant-code` di-resolve server (`platform.resolve_tenant_code`, teraudit `tenant.resolve`); `tenant_id` tidak pernah diketik operator. Kode tenant tak dikenal → audit sentinel UUID nol, dibaca hanya sebagai `migrator` (ADR-002 Adendum 3 A.2c). Operasi tulis memakai advisory lock per tenant (`platform-cli`), sehingga perintah paralel pada tenant sama berjalan berurutan.

## SSE lewat tunnel + HSTS di edge (PLATFORM-008)

Stream `GET /api/outlets/:id/stream` hanya lewat **tunnel bernama** (Quick Tunnel tidak mendukung SSE [1]). Tidak ada opsi
`originRequest` khusus: cloudflared mem-flush `text/event-stream` [2], Cloudflare tidak mengompresi `text/event-stream` [3],
API memasang `no-transform` + `x-accel-buffering: no` (untuk reverse proxy nginx/Caddy bila kelak dipakai di VPS). Batas idle
edge 125 dtk (Proxy Read Timeout → 524) [4] > heartbeat API 25 dtk. Fitur yang menginspeksi body (mis. aturan _Response
Body Buffering_) jangan dipasang untuk `api.` [5].

**Langkah pemilik (dashboard Cloudflare, gratis; butuh akses akun — tidak dilakukan agen):**

1. SSL/TLS → Edge Certificates: _Always Use HTTPS_ = On, _Minimum TLS Version_ = 1.2.
2. Edge Certificates → **HTTP Strict Transport Security (HSTS)** → Enable [6]: _Max Age_ = **1 bulan**, _includeSubDomains_
   = Off, _Preload_ = Off, _No-Sniff_ = On. Naikkan ke 6–12 bulan + includeSubDomains setelah semua subdomain (Pages, `api.`)
   HTTPS stabil ≥1 bulan [7][8]; _Preload_ ditunda (sulit dibatalkan). HSTS di edge, bukan di API (`security-headers.ts`).
3. Verifikasi: `curl -sI https://api.seduhin.biz.id/health | grep -i strict-transport` → `max-age=2592000`;
   `curl -sN -H "Authorization: Bearer <token>" https://api.seduhin.biz.id/api/outlets/<id>/stream` → `event: hello`
   seketika, `: hb` tiap ±25 dtk, tidak putus setelah >125 dtk. Hasil uji tablet Android + iPad dicatat di log run (AC5).

[1] https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/ ·
[2] https://github.com/cloudflare/cloudflared/blob/master/connection/connection.go (`shouldFlush`), `connection/quic_connection.go` ·
[3] https://developers.cloudflare.com/speed/optimization/content/compression/ ·
[4] https://developers.cloudflare.com/fundamentals/reference/connection-limits/ ·
[5] https://developers.cloudflare.com/rules/configuration-rules/response-body-inspection/ ·
[6] https://developers.cloudflare.com/ssl/edge-certificates/additional-options/http-strict-transport-security/ ·
[7] https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Strict-Transport-Security · [8] https://hstspreload.org/

## Catatan risiko

- Server di mesin pribadi tanpa SLA; kafe pilot diberi tahu (KEPUTUSAN §6). RPO ±1 menit (WAL-G) / 24 jam (Drive); RTO ±1 jam.
- Disk USB tercabut → archive WAL gagal, WAL menumpuk di `pg_wal`; `backup-base.sh` gagal keras (cek log harian).
- `pg_dump` wajib superuser `postgres`: role lain tunduk FORCE RLS sehingga dump-nya kosong.
- Postgres tidak membuka port ke host; akses admin lewat `docker compose exec postgres psql`.
