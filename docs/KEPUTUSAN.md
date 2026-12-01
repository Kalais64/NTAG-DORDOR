# Keputusan Final — Modular Multi-Tenant Cafe ERP
_Berlaku per 2026-12-01. Hanya berisi keputusan yang sudah fix. Draf riset dan anggaran yang sudah tidak berlaku
dihapus dari folder (masih ada di riwayat git branch `chore/ai-team-planning`). Detail arsitektur: `docs/architecture/ARCHITECTURE.md`._

## 1. Batasan bisnis
| Topik | Keputusan |
|---|---|
| Modal | Tidak ada dana di muka, dana siaga, maupun kartu kredit. Uji coba/pilot ≈Rp0 |
| Dana akuisisi | Maks **Rp500rb**, hanya untuk mendapatkan klien pertama |
| Belanja lain | Hanya setelah ada klien yang membayar |
| Tim | Founder + agen AI. Tidak ada rekrut. Jadwal tertinggal → pangkas scope, bukan tambah orang |
| Badan usaha | Belum ada; PT ditunda. Legal minimum: NIB perorangan, NPWP, PSE (gratis) |
| Biaya AI | Tidak dihitung dalam anggaran |

## 2. Scope
- **Fase 1 (dibangun sekarang):** CORE_IAM, CORE_CATALOG, CORE_POS, CORE_SHIFT, CORE_REPORT, MOD_TABLE_QR, MOD_KDS.
- **Fase 2–3** (inventory, procurement, CRM, delivery, accounting): **setelah klien berbayar pertama**.
- Payment: **BYO-keys** — tiap kafe memakai akun Midtrans/Xendit miliknya sendiri (KYC oleh kafe). MDR ditanggung kafe.

## 3. Stack
| Lapisan | Pilihan |
|---|---|
| Bahasa / repo | TypeScript, Node 22 LTS, pnpm workspaces + Turborepo |
| Backend | NestJS (Fastify), modular monolith, satu module per modul ERP |
| Database | PostgreSQL 16 + Drizzle (versi exact), satu schema per modul, RLS + `FORCE RLS` |
| Events / jobs | Outbox minimal + pg-boss di proses API |
| Realtime | SSE + heartbeat + catch-up `?since=` |
| Auth | Built-in: JWT 15 mnt + refresh berotasi + argon2id + PIN kasir |
| Kontrak | Zod v4 di `packages/contracts`, diimpor langsung frontend |
| Frontend | React 19 + Vite, TanStack Router/Query, Tailwind v4 + shadcn/ui. 2 app: `apps/staff`, `apps/order` |
| Offline POS | Order + bayar tunai saja (UUIDv7 + idempotency). Tanpa QRIS, void/refund, tutup shift saat offline |
| Testing | Vitest, Testcontainers (Postgres asli), Playwright smoke |
| **Tidak dipakai / ditunda** | orval, LISTEN/NOTIFY (sampai >1 instance), Redis, PgBouncer, Kubernetes |

## 4. Infrastruktur
| Tahap | Topologi | Biaya |
|---|---|---|
| **Uji coba & pilot (sekarang)** | PC/laptop founder (Ubuntu, Docker Compose: API + Postgres) → **Cloudflare Tunnel bernama** (dibuat via CLI `cloudflared`, tanpa onboarding Zero Trust) → `api.<nama>.biz.id`. Frontend di **Cloudflare Pages**. Backup: WAL-G ke disk USB + `pg_dump` harian → Google Drive via **rclone dengan OAuth client sendiri** (consent screen *In production*) | Domain `.biz.id` Rp9.900 th-1 + listrik ±Rp15rb/bln |
| **Klien pertama membayar** | Pindah ke VPS lokal **Biznet Gio NEO Lite** (bayar transfer), Compose & tunnel sama; server rumah jadi staging + salinan backup | Rp80–109rb/bln |
| **Klien besar** | AWS Jakarta (Lightsail + RDS PostgreSQL, PITR) saat >20 outlet, DB >3 GB, CPU p95 >60%, atau data wajib di Jakarta | ±Rp0,9–1 jt/bln |

Syarat wajib sebelum data kafe nyata masuk: uji restore backup lulus. Kafe pilot diberi tahu bahwa server berada di mesin pribadi tanpa SLA.

## 5. Urutan belanja saat klien pertama membayar
1. VPS Biznet Gio (Rp80–109rb/bln)
2. Merek nama aplikasi kelas 42, tarif UMK (Rp500rb) — sebelum itu cek nama di PDKI (gratis)
3. Domain `.com` bila perlu (±Rp210rb/th)
4. Perangkat uji sendiri: printer thermal 80 mm + 58 mm (±Rp0,95 jt); tablet hanya bila outlet belum punya

Aturan teknis wajib (RLS, uang `bigint`, idempotensi, audit, test isolasi tenant) ada di `CLAUDE.md`.
