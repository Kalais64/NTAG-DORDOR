# 03 · Supervisor: Kualitas, Risiko Teknis & Maintainability

## Asumsi
- Tim 2–4 developer full-stack (dibantu agen AI), tanpa DBA/SRE khusus. Bus factor rendah.
- Tahun pertama 5–30 tenant, masing-masing 1–3 outlet, puncak sekitar 1 transaksi/detik per outlet. Beban kecil, jadi yang menentukan adalah kebenaran data, bukan skala.
- Perangkat POS: tablet Android (Chrome) dan PC kasir. Ada printer thermal ESC/POS (USB/BT/LAN) dan cash drawer. iPad tidak didukung di MVP.
- Budget: 1 VPS atau PaaS dan 1 Postgres managed dengan PITR, region Jakarta/Singapura, kira-kira di bawah Rp3 jt/bulan. Satu instance API di MVP.

## Rekomendasi
Pertahankan modular monolith dengan Postgres sebagai satu-satunya infrastruktur, dan jadikan RLS serta idempotensi tidak bisa ditawar sejak hari 1. Pangkas bagian yang belum dibutuhkan: LISTEN/NOTIFY, orval, event-emitter sebagai bus lintas modul, dan offline di luar kasir.

## Tabel keputusan per komponen
| Komponen | Keputusan | Alasan (1 baris) |
|---|---|---|
| NestJS (Fastify) | **Pertahankan** | Module/guard/DI memberi batas modul dan `@RequiresModule` yang bisa ditegakkan. Hono/Fastify polos lebih ringan, tapi batas modul jadi tergantung disiplin tim. |
| Drizzle ORM | **Pertahankan, versi dikunci** | Mendukung `pgPolicy` dan SQL eksplisit cocok untuk RLS. Tapi v1 masih RC (stabil 0.45.x), jadi kunci versi dan bungkus di `packages/db`. Prisma lebih sulit untuk `set_config` per transaksi, dan Kysely tidak punya skema/migrasi. |
| RLS Postgres + `set_config(...,true)` | **Pertahankan (wajib)** | Ini pertahanan berlapis terhadap bug `WHERE` yang terlewat. Syarat: role app tanpa BYPASSRLS dan bukan owner tabel, `FORCE RLS`, dan konteks tenant hanya transaction-local. |
| `@nestjs/event-emitter` | **Batasi** | Event in-memory hilang saat crash. Jangan dipakai untuk efek lintas modul yang kritis (stok, jurnal), cukup untuk notifikasi lokal setelah commit. |
| Outbox | **Pertahankan** | Satu-satunya cara agar stok, jurnal, dan event konsisten dengan transaksi penjualan. |
| pg-boss | **Pertahankan (v12, Node ≥22.12)** | Antrean berbasis Postgres, tanpa Redis. Jadikan relay outbox dan retry webhook sebagai job. Hindari dua mekanisme antrean. |
| SSE | **Pertahankan** | Satu arah, cukup untuk KDS dan status order. Wajib ada heartbeat dan endpoint catch-up `?since=cursor`. |
| LISTEN/NOTIFY | **Tunda** | Butuh koneksi session (tidak jalan di pooler mode transaksi), payload maksimal 8 KB, dan ada lock global saat commit. Dengan satu instance cukup broadcast in-process setelah commit. |
| PWA offline + Dexie | **Pertahankan, scope sempit** | Offline hanya untuk buat order dan bayar tunai di POS. KDS, backoffice, dan QR order online-only. Server tetap otoritatif. |
| Zod → OpenAPI → orval | **Sederhanakan** | Di monorepo TS, frontend bisa langsung impor skema Zod dari `packages/contracts` lewat typed fetch tipis (atau ts-rest). OpenAPI (`z.toJSONSchema` bawaan Zod v4) cukup untuk dokumentasi. orval menambah langkah generate dan risiko drift. |
| Turborepo + pnpm | **Pertahankan** | Murah dan cache bermanfaat. Remote cache bisa menyusul. |
| Vitest + Testcontainers + Playwright | **Pertahankan** | Test RLS harus pakai Postgres asli. Playwright cukup smoke test alur kasir di awal. |
| Belum diputuskan: auth, printing | **Putuskan sekarang** | Klaim token adalah sumber tenant context. Printer ESC/POS dari PWA perlu WebUSB/Bluetooth atau print-bridge/Capacitor. |

## Risiko teratas (maks 5)
1. **Kebocoran tenant (kritis).** Bisa terjadi lewat role app yang owner/superuser (RLS terlewati diam-diam), `SET` level session yang bocor antar request di pool, worker pg-boss atau relay outbox yang jalan tanpa konteks tenant, atau cache/kunci idempotensi tanpa `tenant_id`.
2. **Offline sync POS.** Transaksi ganda saat retry, nomor struk bentrok antar perangkat, harga/menu basi, stok minus, jam perangkat yang tidak akurat, data hilang karena perangkat rusak atau storage dihapus, dan void/refund atas transaksi yang belum tersinkron.
3. **Akuntansi & pembayaran.** Pembulatan pajak/service charge tidak konsisten (per baris atau per nota). Tarif PB1/PBJT berbeda per daerah, jadi jangan hardcode 10%. Ledger yang bisa di-UPDATE. Webhook Midtrans/Xendit yang duplikat atau datang tidak berurutan.
4. **Kompleksitas melebihi kapasitas tim.** Terlalu banyak bagian bergerak (Nest, outbox, pg-boss, SSE, NOTIFY, PWA sync, codegen). Ditambah breaking change Drizzle 1.0, hasilnya waktu tim habis untuk infrastruktur, bukan fitur.
5. **Hardware kasir.** Printer thermal dan cash drawer dari PWA tidak bisa diandalkan lintas perangkat. Kalau baru ketahuan di akhir, ada risiko rewrite ke app wrapper.

## Guardrail: wajib hari 1 vs boleh menyusul
| Hari 1 (wajib) | Nanti (sesuai kebutuhan) |
|---|---|
| Role DB terpisah: `migrator` (owner) dan `app` (NOBYPASSRLS), plus `FORCE ROW LEVEL SECURITY` | PgBouncer/pooler, read replica |
| Satu pintu `withTenant(ctx, fn)`. Lint/dependency-cruiser melarang impor `db` mentah dan impor internal lintas modul | Partisi tabel per tenant/waktu |
| Test CI yang query `pg_policies`: setiap tabel bisnis punya `tenant_id` dan policy. Template test isolasi 2 tenant | LISTEN/NOTIFY saat API lebih dari 1 instance |
| Tenant context hanya dari klaim token. Job/worker membawa `tenant_id` eksplisit di payload | OpenTelemetry tracing penuh (hari 1: log terstruktur + request_id + tenant_id + Sentry) |
| Tipe `Rupiah` (bigint, branded) dan satu modul pembulatan pajak/SC dengan tabel test emas | Remote cache Turbo, preview env per PR |
| Tabel idempotensi `UNIQUE(tenant_id, key)` yang menyimpan respons. UUIDv7 dibuat di klien. Prefix nomor struk per perangkat | Resolusi konflik offline lanjutan (tetap tanpa CRDT) |
| Insert outbox di transaksi yang sama. Handler dedupe `UNIQUE(event_id, handler)` | Load test, chaos test sync |
| Ledger dan audit log append-only (tanpa GRANT UPDATE/DELETE). Koreksi lewat jurnal balik | Penutupan periode akuntansi otomatis |
| Verifikasi signature webhook dan proses idempoten | Rotasi secret otomatis / vault |
| CI: lint, typecheck, test (Testcontainers), build. Gitleaks. Backup + PITR dengan uji restore sekali | Playwright E2E penuh lintas aplikasi |

## Pertanyaan terbuka
- **Backend:** Auth pakai apa (built-in atau penyedia), dan klaim apa saja di token (tenant, outlet, role, modul)? Pembulatan per baris atau per nota? Apakah stok boleh minus saat offline, lalu direkonsiliasi?
- **Backend:** Bagaimana pg-boss dan relay outbox menyetel tenant context? Apakah ada role sistem terpisah yang ber-audit?
- **DevOps:** Postgres managed yang mana, apakah ada PITR, dan apakah koneksi langsung (bukan pooler mode transaksi) bisa dipakai? Target RPO/RTO berapa?
- **DevOps/FE:** Model printer dan perangkat aktual apa? Perlu PoC cetak ESC/POS di minggu 1–2 sebelum mengunci PWA murni.
- **PM:** Berapa lama outlet harus bisa offline (menit atau satu shift penuh)? Transaksi apa saja yang diizinkan offline (non-tunai/QRIS tidak)? Bisakan modul akuntansi ditunda setelah POS + stok stabil?

Sumber: [Drizzle releases](https://orm.drizzle.team/docs/latest-releases) · [Drizzle RLS discussion](https://github.com/drizzle-team/drizzle-orm/discussions/2450) · [Neon: RLS with Drizzle](https://neon.com/docs/guides/rls-query-execution) · [ClickHouse: multi-tenant Postgres](https://clickhouse.com/resources/engineering/multi-tenant-saas-postgres-architecture) · [PgBouncer features](https://pgbouncer.org/features) · [Oban Postgres notifier](https://hexdocs.pm/oban/Oban.Notifiers.Postgres.html) · [pg-boss](https://github.com/timgit/pg-boss) · [nestjs-zod migration](https://raw.githubusercontent.com/BenLorantfy/nestjs-zod/HEAD/MIGRATION.md)
