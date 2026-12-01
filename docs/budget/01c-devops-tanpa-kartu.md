# 01c · DevOps tanpa kartu kredit (pilot ≈Rp0)
_2026-12-01 · devops-engineer · menggantikan jalur Oracle di 01b/06 untuk tahap pilot · **(P)** = perkiraan/belum ada di sumber resmi · ARCHITECTURE.md tidak diubah · Rp500rb akuisisi klien tidak dipakai untuk infra_

**Rekomendasi:** jalankan Docker Compose apa adanya (API Nest + SSE + pg-boss + **PostgreSQL 16 self-managed**, role `migrator`/`app` NOBYPASSRLS non-owner) di **PC/mini PC/laptop milik founder**, diekspos lewat **Cloudflare Tunnel bernama** di domain **`.biz.id` (Rp9.900 tahun pertama)**, frontend di **Cloudflare Pages**, dan backup ke **disk eksternal + Google Drive (rclone)**.

## Opsi
| Opsi | Kartu? | Biaya | Cocok dengan arsitektur? | Risiko |
|---|---|---|---|---|
| **Server lokal founder + Cloudflare Tunnel** | Tidak: akun Cloudflare Free; Tunnel kini di menu Networking > Tunnels, "available on all plans", tanpa syarat bayar di docs (P) | Rp0 + listrik ±Rp15rb/bln (P) | **Penuh**: Postgres asli (RLS, LISTEN/NOTIFY, pg-boss), SSE lewat tunnel (idle timeout 100 dtk, heartbeat 25 dtk) | Listrik/ISP padam (POS offline-first menahan order tunai; QRIS mati), disk rusak, pencurian, tanpa SLA |
| Cloudflare Zero Trust/Access | **Ya**: onboarding wajib isi data pembayaran walau Free (resmi) | Rp0 | Tidak diperlukan | **Jangan dipakai**; cukup Tunnel + WAF Free |
| Quick tunnel `trycloudflare.com` | Tidak, bahkan tanpa akun | Rp0 | Hanya untuk demo | URL acak berganti tiap restart, sehingga origin PWA dan IndexedDB POS ikut hilang. Tanpa SLA |
| Domain `.biz.id` / `.my.id` (Rumahweb) | Tidak; bayar transfer/VA lokal (P) | Rp9.900 th-1; perpanjang Rp60rb (`.biz.id`) / Rp25rb (`.my.id`) | Wajib untuk tunnel bernama; NS dipindah ke Cloudflare Free (P) | Tanpa dokumen khusus menurut registrar (P). `.my.id` ditujukan untuk perorangan |
| Cloudflare Pages (`apps/staff`, `apps/order`) | Tidak (resmi: "no credit card required") | Rp0 | Ya, statis + custom domain `app.`/`order.` | — |
| Neon Free | Tidak | Rp0 | **Tidak muat**: 100 CU-jam/proyek, sedangkan polling pg-boss mencegah suspend (±182 CU-jam). LISTEN putus saat suspend. 1 GB | Tetap butuh host API yang selalu hidup, dan yang gratis-tanpa-kartu tidak ada |
| Supabase Free | Tidak | Rp0 | Parsial (role kustom bisa), 500 MB | Pause saat aktivitas rendah, **tanpa backup/PITR**, region SG |
| Render Free | Diklaim tidak, tapi banyak laporan diminta kartu (P) | Rp0 | **Tidak**: tidur setelah 15 mnt idle, SSE & worker mati | — |
| Koyeb / Fly / Oracle | **Ya** (Koyeb FAQ: hold kartu) | — | — | Gugur |
| Backup: rclone → Google Drive 15 GB + disk USB | Tidak (akun Google biasa) | Rp0 | Ya | Client ID bawaan rclone dipensiunkan 2026, jadi buat OAuth client sendiri (tanpa billing (P)) |

## Topologi terpilih
- **Host:** Ubuntu Server 24.04 amd64, RAM ≥8 GB (min 4), SSD. Disk dienkripsi LUKS. BIOS diset "power on after AC loss". `restart: unless-stopped`. Proyek Compose `prod` dan `staging` terpisah, dengan limit memori.
- **Ingress:** `cloudflared` (service Compose, `--protocol http2`) → `api.<merek>.biz.id`. Tanpa port masuk dan tanpa IP publik, jadi aman di belakang CGNAT ISP rumah. Rate limit di WAF Free (1 rule) (P).
- **Frontend:** Pages direct upload dari GitHub Actions ke `app.`/`order.<merek>.biz.id` (same-site dengan API).
- **Backup:** WAL-G ke storage file di disk USB (arsip WAL, `archive_timeout=300`, PITR 7 hari). `pg_dump -Fc` harian dienkripsi `age`. `rclone sync` ke Google Drive tiap 15 mnt (RPO offsite ±15 mnt (P)). Restore drill bulanan di laptop dev.
- **Deploy:** pull-based, tanpa SSH masuk. Timer systemd di server memantau tag `staging-*`/`v*`, lalu menjalankan `pull → db:migrate (role migrator) → up`. **Monitor:** Sentry Free + heartbeat Better Stack/UptimeRobot (alert saat server rumah mati).

## Penyesuaian untuk backend (bukan perubahan arsitektur)
1. Tidak ada yang wajib karena Postgres-nya penuh. Usulan 01b tetap berlaku: `PGBOSS_POLL_SECONDS` (default 5), relay outbox dibangunkan NOTIFY dengan polling cadangan 30 dtk, pool maks 10.
2. IP klien diambil dari `CF-Connecting-IP`, hanya bila request datang dari `cloudflared` (trust proxy terbatas), untuk rate limit dan audit log.
3. SSE wajib memakai `Content-Type: text/event-stream` (tanpa itu cloudflared mem-buffer), tanpa kompresi, heartbeat ≤25 dtk.
4. URL dari env (`PUBLIC_API_URL`, `CORS_ORIGINS`, `WEBHOOK_BASE_URL`) supaya pindah host/domain cukup ganti env.
5. Webhook Midtrans/Xendit harus tahan server mati: job rekonsiliasi status pembayaran saat startup dan tiap 15 mnt.
6. Bila suatu saat terpaksa memakai Neon: hapus polling pg-boss (relay dipanggil in-process setelah commit + sweep cron 15 mnt), tanpa LISTEN (fan-out SSE in-process), dan memakai koneksi unpooled. **Tidak direkomendasikan.**

## Saat klien pertama membayar
1. **Butuh persetujuan:** VPS Jakarta yang bisa dibayar transfer/VA (P). Pilihan: **Biznet Gio NEO Lite SS 2.1** (1 vCPU/2 GB/60 GB, **Rp80rb/bln**, resmi) atau SS 2.2 (2 vCPU, Rp109rb). Alternatif: IDCloudHost/DomaiNesia 1 GB ±Rp40–48rb (agregator (P)).
2. Pasang Compose, script role, dan `cloudflared` yang sama. Lakukan uji restore dari backup Drive.
3. Cutover malam: hentikan API rumah → dump/restore final → `db:migrate` → jalankan connector tunnel di VPS. DNS tidak berubah, dan antrean offline POS menahan transaksi.
4. Server rumah dijadikan staging + penarik backup VPS (salinan ketiga). Perpanjang domain atau naik ke `.id`/`.com`. Pemicu ke AWS tetap mengikuti 01b.

Sumber: [CF Zero Trust setup](https://developers.cloudflare.com/cloudflare-one/setup/) · [CF Tunnel](https://developers.cloudflare.com/tunnel/get-started/) · [trycloudflare](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/index.md) · [CF Pages](https://www.cloudflare.com/developer-platform/pages/) · [Rumahweb](https://www.rumahweb.com/domain-murah/) · [Hostinger .id](https://www.hostinger.com/id/support/?p=26) · [Neon](https://neon.com/faqs/free-plan-limits-and-quotas) · [Render](https://community.render.com/t/free-but-credit-card-first/24630) · [Koyeb](https://www.koyeb.com/docs/faqs/pricing) · [rclone Drive](https://rclone.org/drive/) · [Biznet Gio NEO Lite](https://biznetgio.com/en/product/neo-lite)
