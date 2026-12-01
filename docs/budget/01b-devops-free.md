# 01b · DevOps Free Tier: pengembangan + pilot (Rp0/bln)
_2026-12-01 · devops-engineer · pelengkap 01-devops (jalur berbayar AWS Jakarta) · batas dicek 2026-12 · **(P)** = perkiraan atau belum ada di sumber resmi · ARCHITECTURE.md tidak diubah_

**Rekomendasi:** jalankan arsitektur apa adanya (Docker Compose berisi API Nest + SSE + pg-boss + **PostgreSQL 16 self-managed**) di **2 VM Oracle Cloud Always Free Ampere A1** (prod + staging, home region Batam bila tersedia, jika tidak Singapura), frontend di **Cloudflare Pages**, dan backup + PITR ke **Cloudflare R2**. Neon dan Supabase tidak dipakai karena kuota compute, pause, dan backup bentrok dengan pg-boss + SSE.

## Topologi gratis
| Komponen | Layanan | Batas free tier | Risiko → mitigasi |
|---|---|---|---|
| API + worker + Postgres (prod) | OCI `VM.Standard.A1.Flex` 1 OCPU/6 GB, arm64, Docker Compose | A1 total **1.500 OCPU-jam + 9.000 GB-jam/bln (= 2 OCPU/12 GB)**, dipotong setengah sejak 15-6-2026 · block 200 GB · egress 10 TB/bln | Jika kuota A1 terlewati, **semua** VM A1 dinonaktifkan: maks 2 × (1 OCPU/6 GB) = 1.488 OCPU-jam pada bulan 31 hari, jangan buat VM ketiga walau sementara. Reklamasi terjadi bila selama 7 hari CPU p95, jaringan, dan memori <20% → upgrade ke PAYG (tetap Rp0 selama dalam kuota, budget alert $1) (P). Bisa muncul "out of host capacity" saat membuat VM |
| Staging + uji restore | VM A1 kedua 1 OCPU/6 GB, Postgres di Docker | termasuk kuota di atas | sama |
| Region | `ap-batam-1` (Indonesia North, live 15-5-2025, 1 AD, mendukung A1) atau `ap-singapore-1` | home region dipilih sekali saat daftar; VM Always Free hanya di home region | Batam belum pasti muncul di form Free Tier (P). Latensi Jakarta→Batam/SG ±15–30 ms (P) |
| Ingress, TLS, WAF | Cloudflare Free + Tunnel (`cloudflared`, tanpa port terbuka) | idle timeout proxy 100 dtk; rate limit 1 rule (P) | heartbeat SSE 25 dtk sudah aman; tunnel memakai `--protocol http2` (P) |
| `apps/staff`, `apps/order` | Cloudflare Pages (direct upload dari Actions) | 500 build/bln, bandwidth statis tanpa batas (P) | — |
| Backup | Cloudflare R2 | 10 GB-bln, 1 jt op A, 10 jt op B, egress gratis | aktivasi R2 butuh metode bayar (P); cadangannya OCI Object Storage gratis 10–20 GB |
| CI/CD | GitHub Free + Actions (runner hosted x86) | repo private 2.000 mnt/bln, Packages + artifact 500 MB; repo publik tanpa batas | image arm64 dibangun di VM lewat SSH deploy, tanpa GHCR dan QEMU; `turbo --affected`; E2E nightly. Tanpa self-hosted runner karena biaya $0,002/mnt belum jelas (P) |
| Error + cron | Sentry Developer | 5k error, 5 jt span, 1 user, 1 cron monitor (P) | sampling trace rendah; cron monitor dipakai untuk job backup |
| Uptime | Better Stack Free atau UptimeRobot Free (50 monitor/5 mnt) | ToS UptimeRobot untuk penggunaan komersial bertentangan antarsumber (P) | utamakan Better Stack |
| Log | pino JSON → Docker `json-file` (rotasi 7 hari) | disk VM | belum ada pencarian terpusat; Grafana Cloud Free bila perlu (P) |
| Email | Resend Free 3.000/bln, 100/hari, 1 domain (P); cadangan Brevo 300/hari (P) | butuh domain sendiri | email masuk lewat Cloudflare Email Routing |
| Domain | **satu-satunya biaya**: .com ±Rp210rb/th (01-devops) | — | Opsi Rp0 murni: `*.pages.dev` + API `api.<ip>.sslip.io` dengan Caddy/Let's Encrypt. Konsekuensinya tanpa WAF, tanpa tunnel, dan tanpa email domain |

**Ditolak:** **Neon Free** (100 CU-jam/proyek, suspend hanya setelah 5 mnt tanpa query; polling pg-boss tiap 2 dtk mencegah suspend → 0,25 CU × 730 jam = 182 CU-jam, kuota habis ±hari ke-16; LISTEN hilang tiap suspend; storage 1 GB, egress 5 GB, restore 6 jam; role NOBYPASSRLS via SQL sebenarnya didukung) · **Supabase Free** (500 MB, di-pause bila aktivitas rendah seminggu, tanpa backup otomatis (P), egress 5 GB; role kustom bisa asal bukan anggota `postgres`) · **Render Free** (tidur setelah 15 mnt idle (P), SSE putus) · **Koyeb Free** (512 MB/0,1 vCPU, scale-to-zero 1 jam, hanya Frankfurt/Washington).

**Kartu:** Oracle mewajibkan kartu internasional untuk verifikasi, dan kartu lokal sering ditolak (P). R2 juga butuh metode bayar (P). GitHub, Sentry, Resend, dan Pages tidak butuh kartu.

## Backup minimum gratis
- Role disamakan dengan RDS: `migrator` sebagai pemilik tabel, `app` dengan NOSUPERUSER NOBYPASSRLS dan bukan pemilik. Keduanya dibuat oleh init script Compose.
- **WAL-G → R2:** base backup mingguan + arsip WAL kontinu (zstd, `archive_timeout=300`) memberi **PITR 7 hari**; simpan 2 base backup.
- `pg_dump -Fc` harian, dienkripsi dengan `age`, dikirim ke R2 (14 harian + 4 mingguan) dan disalin ke OCI Object Storage. Dengan begitu data tetap selamat bila salah satu provider hilang.
- Backup volume boot/block OCI mingguan (gratis maks 5) untuk memulihkan VM. Restore drill bulanan ke staging; bila gagal atau terlewat, Sentry Cron mengirim alert. Target RPO ≤5 mnt, RTO ±1 jam (P).

## Batas kapasitas (P)
Asumsi: 1 order lengkap (order, item, payment, outbox, event, indeks) ±5 KB; 300 transaksi/outlet/hari; 3 perangkat SSE per outlet. Prod 1 OCPU/6 GB nyaman sampai **±15–20 outlet, ±6.000 transaksi/hari, ±150 koneksi SSE**. CPU bukan pembatas pertama.
- Yang lebih dulu habis: R2 10 GB (saat DB ±3 GB, kira-kira 15 outlet × 12 bln), email 100/hari, dan Sentry 5k error/bln.
- Pembatas non-teknis: **tidak ada SLA**, dan akun Free bisa direklamasi atau ditangguhkan sepihak (P). Jangan menjanjikan SLA ke tenant selama di jalur ini.

## Pemicu upgrade & jalur migrasi ke AWS Jakarta
**Pemicu (mana yang lebih dulu):** kontrak klien besar/berbayar yang menuntut SLA · tenant mensyaratkan data di Jakarta/UU PDP · DB >3 GB atau R2 >8 GB · CPU p95 prod >60% selama 7 hari atau >20 outlet · insiden reklamasi/kapasitas Oracle · >1 orang perlu Sentry atau Actions >2.000 mnt/bln.

**Jalur (±1 hari kerja, downtime ±30 mnt malam hari; antrean offline POS menahan transaksi):** (1) buat Lightsail 2 GB + RDS PG16 db.t4g.micro PITR 7 hari, biaya dari 01-devops prod **$36 ≈ Rp707rb/bln** + staging Lightsail 1 GB $7 ≈ Rp138rb, **butuh persetujuan** → (2) jalankan migrasi Drizzle + script role yang sama di RDS → (3) `pg_dump`/`pg_restore` (logical replication bila DB besar) → (4) build image amd64 (CI multi-arch) → (5) alihkan origin Tunnel/DNS di Cloudflare → (6) VM Oracle jadi staging gratis.

## Usulan penyesuaian untuk backend (bukan perubahan arsitektur)
1. pg-boss tetap satu proses dengan API (`WORKER_ENABLED=true`). Jadikan interval polling env (`PGBOSS_POLL_SECONDS`, default 5). Relay outbox dibangunkan NOTIFY, dengan polling cadangan 30 dtk, supaya CPU dan volume WAL (yang ikut diarsipkan) tetap kecil.
2. Migrasi dan seed tidak boleh butuh superuser, dan hanya memakai extension yang tersedia di RDS (tanpa `pg_cron`), supaya pindah ke RDS tanpa ubah kode.
3. Batasi memori: pool DB maks 10, Node `--max-old-space-size=768`. Semua dependensi native wajib punya prebuild linux-arm64 (mis. `@node-rs/argon2`) (P).
4. Email dan storage lewat adapter yang dipilih via env (`MAIL_PROVIDER=resend|ses`, `S3_ENDPOINT` untuk R2/S3), supaya migrasi cukup dengan mengganti env.
5. Sediakan `/healthz` (liveness) dan `/readyz` (cek DB + pg-boss). Route SSE tanpa kompresi, dengan header `X-Accel-Buffering: no` dan heartbeat ≤25 dtk.
6. Sentry: kirim 100% error, `tracesSampleRate` 0,05, beri tag `tenant_id`/`outlet_id`.

Sumber: [OCI Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm) · [OCI Batam](https://docs.oracle.com/iaas/releasenotes/oci/new-region-batam.htm) · [pemotongan A1](https://linuxiac.com/?p=214114) · [Neon plans](https://neon.com/docs/introduction/plans) · [Neon scale-to-zero](https://neon.com/docs/introduction/scale-to-zero) · [Neon roles](https://neon.com/docs/manage/roles/) · [Supabase pause](https://supabase.com/kb/faqs/platform/free-project-pausing) · [Supabase roles](https://supabase.com/docs/guides/database/postgres/roles) · [R2](https://developers.cloudflare.com/r2/pricing/) · [GitHub Actions](https://docs.github.com/en/billing/concepts/product-billing/github-actions) · [Koyeb](https://www.koyeb.com/docs/run-and-scale/scale-to-zero) · [Sentry](https://sentry.io/pricing/) · [UptimeRobot](https://help.uptimerobot.com/en/articles/11604710-who-is-uptimerobot-s-free-plan-for) · [Resend](https://automationatlas.io/answers/resend-free-tier-explained-2026/)
