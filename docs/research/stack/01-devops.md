# 01 — DevOps: Infrastruktur & Biaya Operasional
_Riset 2026-12-01 · devops-engineer · kurs asumsi Rp17.700/USD (Agt 2026) · **(P)** = perkiraan sendiri, bukan harga resmi · harga belum PPN 11%._

## Asumsi
- Tim 2–4 dev, tanpa SRE; ops dikerjakan sambilan (≤2 jam/minggu). Repo GitHub private paket Free/Team.
- Beban kecil: pilot 1–5 outlet <2k transaksi/hari; 50 outlet ±15–25k transaksi/hari (P) — muat di 1 Postgres 2 vCPU.
- POS/KDS = PWA offline-first → tambahan latensi 20–30 ms tidak kritis; yang kritis: tidak kehilangan data + uptime jam buka (07–23 WIB).
- Perangkat: tablet Android/PC + printer thermal lewat browser; tidak ada server di outlet. Budget pilot ≤Rp1 jt/bln.

## Rekomendasi
Pilot di **AWS Jakarta (ap-southeast-3)**: 1 VM Lightsail (Docker Compose: API + Caddy) + **RDS PostgreSQL 16 db.t4g.micro** dengan PITR 7 hari, frontend statis di CDN (±$35–50/bln), lalu naik ke RDS Multi-AZ + 2 instance API di region yang sama tanpa migrasi data.

## Perbandingan opsi
| Opsi | Pilot 1–5 outlet /bln | 50+ outlet /bln | Latensi ke JKT | Beban ops | Backup / PITR | Catatan |
|---|---|---|---|---|---|---|
| **A. VPS lokal** (IDCloudHost / Biznet Gio) + Postgres self-host di Docker | VPS 2 vCPU/4 GB Rp105–356rb + object storage backup → **±Rp0,2–0,5 jt ($12–28)** | (P) Rp1,5–3 jt (2–3 VPS + replika manual) | <10 ms (P) | **Tinggi**: patch OS, tuning PG, WAL-G/pgBackRest, failover manual | DIY; PITR hanya jika WAL archiving dikonfigurasi & diuji | Termurah, tapi seluruh risiko data di tim; bus factor 1 |
| **B. PaaS Singapura**: Railway (Pro) + Neon Launch (SG) | Railway min $20 (termasuk $20 usage) + Neon $0,106/CU-jam; pg-boss polling bikin compute tak pernah scale-to-zero → 0,25 CU×730 jam ≈ $19 + storage $0,35/GB → **±$40–45 (Rp0,7–0,8 jt)** | (P) $130–250 (Neon 1–2 CU always-on $77–155 + Railway) | 15–30 ms (SG↔JKT) | **Paling rendah**: git-push deploy, DB terkelola | Neon restore window ≤7 hari | Data di luar negeri. Pooler Neon (PgBouncer transaction) tak dukung LISTEN/SET session → SSE & pg-boss wajib direct connection. Postgres bawaan Railway = container+volume, bukan PITR |
| **C. AWS Jakarta**: Lightsail + RDS | Lightsail 2 GB $12 / 4 GB $24 + RDS db.t4g.micro ≈ $18 (pihak ketiga) + storage (P) $3–5 → **±$35–50 (Rp0,6–0,9 jt)** | (P) $250–400 (RDS db.t4g.medium $74 ×2 Multi-AZ + 2 EC2/ECS + ALB) | <10 ms (P) | **Sedang**: 1 VM di-patch, DB dikelola AWS | Automated backup + PITR (retensi 1–35 hari) | Lightsail ada di Jakarta sejak Agt 2025 (kuota transfer separuh). Lightsail↔RDS via VPC peering. Jalur tumbuh mulus |
| **D. GCP Jakarta**: Cloud Run + Cloud SQL | Cloud SQL db-standard-1 ≈ $64 (pihak ketiga) + Cloud Run min-instance 1 → (P) **$90–120** | (P) $300–500 | <10 ms (P) | Sedang–rendah | Backup + PITR terkelola | Termahal untuk pilot; SSE long-lived kurang cocok dengan model per-request Cloud Run |

Dicoret: **Supabase Pro** $25 + PITR add-on $100/bln (7 hari) → >$130 hanya untuk DB, dan Auth/Storage-nya tidak dipakai (NestJS). **Render SG** (web $7 + Postgres Basic ~$19, pihak ketiga) setara opsi B.

## Yang ditunda
Stack CLAUDE.md **tidak berat dari sisi infra**: pg-boss, outbox, event-emitter, LISTEN/NOTIFY semuanya memakai Postgres yang sama — tanpa Redis/broker. Bebannya ada di kompleksitas kode, bukan ops.

| Item | Keputusan MVP | Alasan |
|---|---|---|
| Turborepo | Pakai; remote cache & filtering `--affected` ditunda sampai CI >10 menit | Overhead konfigurasi kecil |
| pg-boss | Pakai; worker di proses API yang sama | Tanpa infra baru; pisah service saat beban naik |
| Sentry | Paket Developer gratis (5k error/bln, 1 user) | Setup <1 jam; Team ~$26/bln bila >1 orang perlu akses |
| Prometheus/Grafana/Loki, OTel tracing | Tunda | Log JSON pino → CloudWatch/stdout + uptime check gratis cukup |
| Kubernetes, Terraform penuh, blue/green, multi-region | Tunda | 1 VM + compose; runbook + skrip dulu |
| Redis, PgBouncer | Tunda | Koneksi <100; pooler transaction mode merusak LISTEN & `SET` session |
| Playwright E2E per PR, preview env per PR | Tunda (E2E nightly / di `main`) | Hemat menit CI; staging + prod cukup |
| Renovate | Ganti Dependabot (bawaan GitHub) | Nol setup |

## CI/CD & backup minimum
- **CI** (1 workflow, PR + `main`): `pnpm install --frozen-lockfile` + cache store → lint → typecheck → test (Postgres 16 service container, role app non-superuser agar test RLS valid) → build; `concurrency` cancel-in-progress.
- **CD**: merge `main` → image ke GHCR → job `migrate` (drizzle-kit, role migrator) → deploy staging → smoke `/health`. Prod: push tag `v*` oleh maintainer → job sama. *Required reviewers* environment di repo private butuh GitHub Enterprise → pakai tag protection sebagai gerbang.
- **Backup**: RDS automated backup + PITR 7 hari (staging 1 hari) **plus** `pg_dump` harian terenkripsi ke S3 bucket terpisah (retensi 30 hari) — backup otomatis ikut hilang bila instance terhapus. Uji restore bulanan ke staging; target RPO ≤5 menit, RTO ≤4 jam.
- **Edge**: Cloudflare free (TLS, header keamanan, WAF/rate limit dasar) di depan API & PWA. AWS Budget alarm sejak hari pertama.

## Risiko
- **Data residency**: PP 71/2019 membolehkan PSE privat menyimpan data di luar negeri bersyarat; transfer lintas negara di UU PDP 27/2022 perlu cek legal bila pilih B (SG). C/D aman.
- **Serverless DB + pg-boss**: polling terus-menerus → biaya Neon tidak turun saat sepi; cold start bila scale-to-zero aktif.
- **Kurs**: tagihan USD, rupiah melemah (Rp16.705 Des 2025 → Rp17.693 Agt 2026).
- **Single-AZ di pilot**: VM/DB mati = backoffice & QR order mati; POS harus tetap jalan offline lalu sinkron — wajib diuji.
- **Bus factor ops**: runbook deploy, migrasi, dan restore wajib tertulis sebelum go-live.

## Pertanyaan
- **Backend**: worker pg-boss & SSE boleh satu proses dengan API di MVP? Siapkan `/health` + `/ready`, validasi env saat startup, dan pemisahan role DB `app` (RLS, non-owner) vs `migrator` (owner)? Berapa koneksi per instance (pool + 1 listener)?
- **PM**: target jumlah outlet 6 & 12 bulan? SLA/jam operasional ke tenant? Ada klien yang mensyaratkan data di Indonesia?
- **Supervisor**: setuju daftar "ditunda"? Pilih C (AWS Jakarta) atau B (Railway + Neon SG)?
- **Butuh persetujuan**: akun AWS + resource berbayar (±$35–50/bln pilot), pemegang billing, pindah DNS ke Cloudflare.

Sumber: [Railway](https://docs.railway.com/pricing/plans) · [Neon](https://neon.com/pricing) · [Neon pooling](https://neon.com/docs/connect/connection-pooling) · [Supabase PITR](https://supabase.com/docs/guides/platform/manage-your-usage/point-in-time-recovery) · [Lightsail](https://aws.amazon.com/lightsail/pricing/) · [Lightsail Jakarta](https://aws.amazon.com/about-aws/whats-new/2025/08/amazon-lightsail-in-jakarta-region) · [RDS t4g (Spare Cores)](https://sparecores.com/database/aws/db.t4g.micro) · [RDS t4g.medium (Bytebase)](https://www.bytebase.com/dbcost/rds/instance/db.t4g.medium/) · [Cloud SQL (Bytebase)](https://www.bytebase.com/dbcost/cloudsql/instance/db-standard-1.md) · [IDCloudHost (whtop)](https://www.whtop.com/id/plans/idcloudhost.com/148742) · [Render](https://getdeploying.com/render) · [Sentry](https://sentry.io/pricing/) · [Latensi JKT–SG](https://www.economize.cloud/resources/aws/latency/ap-southeast-3-vs-ap-southeast-1/) · [GitHub environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) · [PP 71/2019](https://www.hukumonline.com/berita/a/mengenal-pokok-pokok-aturan-baru-pp-pste-lt5de653d86d627/?page=all) · [Kurs](https://finansial.bisnis.com/read/20260824/90/1998500/cek-kurs-dolar-as-di-bca-bri-mandiri-dan-bni-hari-ini-24-agustus-2026)
