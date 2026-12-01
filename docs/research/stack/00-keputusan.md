# 00 · Ringkasan Keputusan Stack (startup)
_2026-12-01 · disusun orchestrator dari 01-devops, 02-pm, 03-supervisor, 04-backend · status: **menunggu keputusan pemilik produk**_

## Konsensus tim (disepakati 4 peran)
| Area | Keputusan | Status |
|---|---|---|
| Arsitektur | Modular monolith, Postgres sebagai satu-satunya infra (tanpa Redis/broker) | Hari-1 |
| Bahasa / repo | TypeScript, pnpm workspaces + Turborepo minimal | Hari-1; remote cache tunda |
| Backend | Node 22 + NestJS (Fastify), Drizzle versi exact | Hari-1 |
| Isolasi tenant | RLS + `FORCE RLS`, satu pintu `withTenant`, role `migrator`/`app`/`sys_relay` (NOBYPASSRLS), test isolasi di CI | Hari-1 (tak bisa ditawar) |
| Kontrak | Zod v4 di `packages/contracts`, diimpor langsung oleh FE; OpenAPI hanya dokumentasi | Hari-1; **orval dibuang** |
| Events / jobs | Outbox **minimal** (event lintas modul saja) + pg-boss di proses API | Hari-1 |
| Realtime | SSE + heartbeat + catch-up `?since=` | Hari-1; **LISTEN/NOTIFY tunda** sampai >1 instance |
| Offline POS | Hanya buat order + bayar tunai; katalog read-only; tanpa void offline; UUIDv7 + tabel idempotensi | Hari-1 |
| Auth | Built-in: JWT 15 mnt + refresh berotasi + argon2id + PIN kasir; modul aktif tidak di token | Hari-1 |
| Uang | `Rupiah` bigint; pajak/SC dibulatkan **per nota**; ledger & audit append-only | Hari-1 |
| Infra | AWS Jakarta: Lightsail (Docker Compose) + RDS PG16 + PITR 7 hari, Cloudflare, Sentry free | ±$35–50/bln pilot |
| Ditunda | Redis, PgBouncer, K8s/Terraform, Grafana/OTel, E2E per PR, UI aktivasi modul | Sesuai pemicu di 01/04 |

Perubahan dari `CLAUDE.md` saat ini: orval dihapus, LISTEN/NOTIFY ditunda, offline dipersempit, event-emitter hanya untuk notifikasi post-commit.

## Yang tidak disepakati / dicatat
- PM sempat usul menunda outbox & Turborepo → Supervisor & Backend menolak (outbox ±2 hari, Turborepo ±1 jam). Diputuskan tetap, versi minimal.
- Supabase (PM: tercepat untuk 1–2 dev) ditolak DevOps (PITR $100/bln) dan Backend (logika uang pindah ke SQL, lock-in).

## Keputusan pemilik produk (urut prioritas)
1. **Hosting & lokasi data:** AWS Jakarta (rekomendasi) vs Railway+Neon SG; siapa pemegang billing.
2. **Model payment:** akun merchant per tenant vs platform (xenPlatform); Midtrans vs Xendit.
3. **Badan usaha:** sudah ada? Syarat KYC payment (aktivasi 7–15 hari).
4. **Perangkat POS:** Android (rekomendasi) vs iPad (Web Bluetooth tidak ada di iOS → butuh wrapper).
5. **Batas offline:** usul 1 shift (8 jam), order + tunai saja.
6. **Stok sederhana di Fase 1?** Pesaing (Majoo Starter Rp249rb) sudah punya; +3–4 hari.
7. **Pajak default:** harga include/exclude PB1, SC kena PB1, pembulatan tunai.
8. **Jadwal Fase 1:** 6 minggu (scope dipangkas, lihat 02-pm) vs 8–9 minggu (scope penuh).

## Aksi minggu 0 (tidak tergantung keputusan teknis)
- Daftar sandbox Midtrans/Xendit + siapkan dokumen KYC.
- Ajukan akses partner API GoFood/GrabFood/ShopeeFood (persetujuan tidak pasti).
- Spike printer thermal ESC/POS dengan 2–3 model di tablet Android.
