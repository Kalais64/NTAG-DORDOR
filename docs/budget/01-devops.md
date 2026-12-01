# 01 · DevOps: Infra, Domain, Email, CI, Monitoring (7 bulan)
_2026-12-01 · devops-engineer · angka dasar dari research/stack/01-devops (opsi C, AWS Jakarta) · Rp17.700/USD + PPN PMSE 11% = **Rp19.650/USD** · **(P)** = perkiraan · bln 1 = mgg 0–3, bln 2 = mgg 4–7 (staging mgg 4, prod menagih mgg 6), bln 3–4 bangun, bln 5–7 pilot_

| item | A/B/C | sekali bayar Rp | bulanan Rp | bulan aktif (1–7) | pemicu beli | sumber/(P) |
|---|---|---|---|---|---|---|
| Prod: Lightsail 2 GB $12 + RDS PG16 db.t4g.micro single-AZ, PITR 7 hr $18 + storage/backup $4 + S3 pg_dump/CloudWatch/SES $2 | A/B/C | 0 | 707rb ($36) | 2–7 | go-live pilot mgg 6 | 01-devops; harga Lightsail Jakarta & SES $0,10/1k email (P) |
| Staging: Lightsail 1 GB, Postgres di Docker (tanpa RDS) | A/B/C | 0 | 138rb ($7) | 2–7 | CD `main` aktif mgg 4 | (P) |
| Kredit AWS Free Tier akun baru $100 (langsung saat daftar) | A/B/C | −1,77 jt | 0 | dipakai bln 2–4 | buat akun | aws.amazon.com/free; tidak menutup PPN (P) |
| Domain .com via Cloudflare Registrar (harga pokok, perpanjangan sama, tanpa dokumen) | A/B/C | 210rb ($10,46/th) | 0 | 1 | nama brand final | whtop/Cloudflare (P) |
| Cloudflare Free: DNS, TLS, WAF/rate limit dasar, Pages untuk PWA statis, Email Routing | A/B/C | 0 | 0 | 1–7 | domain dibeli | cloudflare.com |
| Email domain: Zoho Mail Forever Free (5 user, web+app, tanpa IMAP) | A/B/C | 0 | 0 | 1–7 | butuh kirim dari hello@/support@ | zoho.com/mail |
| GitHub Pro (A, 1 seat) / Team (B 2 seat; C 3 seat bln 1–4, 2 seat bln 5–7) $4/seat: environment + secret prod di repo private, rulesets, 3.000 menit Actions | A / B / C | 0 | 79rb / 157rb / 236→157rb | 1–7 | repo private + kontraktor punya akses tulis | github.com/pricing (P untuk PPN) |
| Sentry Developer (5k error/bln, 1 user), UptimeRobot free, GHCR, AWS Budgets alarm | A/B/C | 0 | 0 | 1–7 | sebelum go-live | sentry.io/pricing |

**Total per bulan (Rp rb)** — kredit $100 menutup bln 2–3 dan sebagian bln 4:

| Skenario | 1 | 2 | 3 | 4 | 5 | 6 | 7 | **Total 7 bln** |
|---|---|---|---|---|---|---|---|---|
| A | 289 | 79 | 79 | 844 | 924 | 924 | 924 | **Rp4,06 jt** |
| B | 367 | 157 | 157 | 922 | 1.002 | 1.002 | 1.002 | **Rp4,61 jt** |
| C | 446 | 236 | 236 | 1.001 | 1.002 | 1.002 | 1.002 | **Rp4,93 jt** |
Burn tetap setelah kredit habis ±Rp0,92–1,0 jt/bln. Tanpa kredit AWS: tambah Rp1,77 jt. Kredit tambahan $100 lewat "misi" Free Tier (P) atau AWS Activate Founders $1.000 (P, butuh PT + situs) **tidak dihitung**; bila cair, total turun ke ±Rp2,3 jt atau mendekati biaya GitHub + domain saja.

**Biaya per outlet tambahan (P):** 1–10 outlet muat di instance yang sama, marginal ±Rp5–15rb/outlet/bln (SES, S3, log). Kenaikan bertahap ±15 outlet: RDS t4g.small +Rp350rb, Lightsail 4 GB +Rp240rb. Di 50 outlet ($250–400/bln, 01-devops) ±Rp100–160rb/outlet/bln, masih di bawah harga Majoo Rp249rb.
**AWS Jakarta vs Railway+Neon (SG), bln 2–7:** Railway Pro $20 + Neon Launch always-on ±$19 + storage + branch staging (P) ≈ $45–50/bln → **Rp5,3–5,9 jt** vs AWS Rp5,07 jt bruto / **Rp3,3 jt** setelah kredit. Railway+Neon **lebih mahal ±Rp2–2,6 jt** dan data di luar negeri. Tetap pilih AWS Jakarta.

**Ditunda + pemicunya:** RDS Multi-AZ +Rp350rb/bln (>5 outlet berbayar atau ada SLA tertulis) · Sentry Team $26 ≈ Rp510rb/bln (>5k error/bln atau >1 orang perlu triage; sementara alert Sentry diteruskan lewat email) · Google Workspace/Zoho berbayar (>5 mailbox atau butuh IMAP) · .id/.co.id ±Rp250–300rb/th, perpanjangan .id mulai Rp253rb (P); .co.id wajib NIB/akta + KTP, Cloudflare tidak menjual .id (beli setelah PT/NIB ada, bila butuh kepercayaan lokal) · menit Actions tambahan ±$0,006/menit (P) (bila >3.000 menit/bln; mitigasi `turbo --affected`, E2E nightly) · CloudFront/Route 53 (Cloudflare gratis sudah cukup).
**Catatan risiko biaya:** paket Free AWS otomatis berakhir setelah 6 bln atau saat kredit habis. Upgrade ke Paid sebelum prod (sisa kredit tetap berlaku sampai 12 bln). **Jangan** gabung AWS Organization/Control Tower karena kredit langsung hangus.

**Pertanyaan:** (1) Siapa pemegang kartu billing internasional AWS/GitHub/Cloudflare? Biaya kartu luar negeri belum dihitung. (2) Setuju membuat akun AWS baru (resource berbayar ±$43/bln mulai mgg 4), beli domain .com, dan memindahkan DNS ke Cloudflare? (3) Nama domain final? (4) Ajukan AWS Activate Founders setelah PT + landing page siap?

Sumber: [AWS Free Tier](https://aws.amazon.com/free/faqs/) · [AWS kredit $200](https://aws.amazon.com/about-aws/whats-new/2025/07/aws-free-tier-credits-month-free-plan) · [SES](https://aws.amazon.com/ses/pricing/) · [GitHub Actions 2026](https://github.blog/changelog/2025-12-16-coming-soon-simpler-pricing-and-a-better-experience-for-github-actions/) · [Cloudflare .com](https://www.whtop.com/plans/cloudflare.com/135912) · [Zoho Free](https://www.zoho.com/mail/zohomail-pricing.html) · [.id Hostinger](https://www.hostinger.com/id/tld/domain-id) · harga lain dari research/stack/01-devops.md
