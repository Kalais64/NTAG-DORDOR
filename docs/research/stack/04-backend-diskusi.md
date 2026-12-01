# 04 — Backend: Tanggapan, Jawaban & Stack Final
_2026-12-01 · backend-engineer · menanggapi 01-devops, 02-pm, 03-supervisor · **(P)** = perkiraan._

## 1. Tanggapan & resolusi konflik
| Poin (sumber) | Sikap | Alasan / resolusi |
|---|---|---|
| Outbox ditunda (PM) vs wajib (Sup) | **Wajib, versi minimal** | 1 tabel `outbox_event` + relay pg-boss, hanya untuk event lintas modul (`OrderPaid`, `PaymentSettled`, `ShiftClosed`); ±2 hari (P). Tanpa outbox, stok/laporan bisa beda dengan penjualan saat crash. |
| Turborepo ditunda (PM) | **Tidak setuju** | Setup ±1 jam, `turbo.json` minimal; yang ditunda cukup remote cache (setuju DevOps). |
| orval dibuang (PM, Sup) | Setuju | FE impor skema Zod langsung + typed fetch/ts-rest; OpenAPI tetap dibuat untuk dokumentasi. |
| Offline hanya order + tunai, katalog read-only (PM, Sup) | Setuju | QRIS butuh online; void/refund offline dilarang. |
| LISTEN/NOTIFY ditunda (Sup) | Setuju | 1 instance → broadcast in-process setelah commit; NOTIFY baru saat API >1 instance. |
| event-emitter dibatasi (Sup) | Setuju | Hanya notifikasi post-commit (fan-out SSE), bukan bus antar modul. |
| Pooler vs direct (DevOps, Sup) | **Direct connection** | Koneksi <30; catatan: `set_config(...,true)` aman di pooler transaction mode, yang rusak hanya LISTEN & lock sesi — pooler tetap tak perlu. |
| Lightsail+RDS (C) vs Railway+Neon (B) | **C** | pg-boss polling bikin Neon always-on (hemat hilang); SSE long-lived cocok di VM; PITR + role kustom (NOBYPASSRLS) bisa di RDS; data di Indonesia. |
| Supabase-centric (PM) | Tidak setuju | Hemat ±2–3 hari auth (P), tapi logika uang/idempotensi/outbox pindah ke SQL/Edge Functions dan lock-in. |
| Drizzle versi dikunci, `withTenant` satu pintu, dependency-cruiser (Sup) | Setuju | Versi exact di `packages/db`; policy RLS ditulis di migrasi SQL yang di-review. |
| Worker + SSE satu proses (DevOps) | Setuju | Flag env `WORKER_ENABLED` agar bisa dipisah tanpa ubah kode. |

## 2. Jawaban untuk backend
- **Auth & klaim token (Sup):** built-in (jose + argon2id), bukan penyedia: butuh PIN kasir & login perangkat POS, tanpa biaya per-MAU. Access JWT 15 menit + refresh token opaque berotasi di DB (bisa dicabut). Klaim: `sub`, `tid`, `oid` (outlet aktif), `role`, `did` (device POS), `pv` (versi hak akses). **Modul tidak masuk token**: dibaca dari `tenant_module` (cache 60 dtk, invalidasi saat diubah) supaya aktivasi langsung berlaku. Ganti outlet = token baru. Device POS: refresh token device 30 hari agar antrean offline tetap bisa disinkron.
- **Pembulatan pajak/SC (Sup):** **per nota**, aritmetika bigint, tarif dalam basis poin per outlet. Urutan: subtotal setelah diskon → `SC = round(subtotal × sc_bp)` → `PB1 = round((subtotal + SC) × tax_bp)` (flag `tax_on_service_charge`, default true) → half-up ke rupiah utuh. Alokasi per baris untuk laporan pakai largest-remainder agar jumlah = nota. Pembulatan tunai (Rp100/500) = baris `rounding_adjustment` terpisah. Satu modul `money/tax` + tabel test emas. Default harga include/exclude pajak: **PERLU KEPUTUSAN**.
- **Stok minus saat offline (Sup):** **boleh**. Penjualan offline adalah fakta; sinkron tidak pernah menolak order yang sudah dibayar. Saldo minus diberi flag + notifikasi, diselesaikan lewat opname. HPP saat minus pakai average cost terakhir. Blokir "habis" hanya di POS online/QR order (konfigurasi outlet).
- **Tenant context worker/outbox (Sup):** setiap payload job wajib `tenantId` (+`outletId`), divalidasi Zod oleh wrapper `runJob()` yang memanggil `withTenant({..., actor:'system:<job>'})` dengan role `app` (RLS tetap aktif). Relay outbox memakai role `sys_relay` **NOBYPASSRLS** yang hanya punya GRANT + policy `USING (true)` di `outbox_event`; tidak bisa membaca tabel lain.
- **Bypass RLS lintas-tenant (PM, Sup):** role runtime **tidak pernah** BYPASSRLS. Kebutuhan lintas-tenant lewat fungsi `SECURITY DEFINER` sempit yang tercatat di `platform_audit`: `list_active_tenants()` (job malam → fan-out 1 job per tenant), `resolve_payment_tenant(provider, ext_id)` (webhook tanpa token, setelah signature diverifikasi), agregat billing/usage. Test CI: `app`/`sys_relay` `rolbypassrls=false` & bukan owner; `sys_relay` gagal `SELECT orders`; job konteks A tak bisa baca B; cakupan `pg_policies` setiap tabel ber-`tenant_id`.
- **Idempotensi & offline (Sup):** order memakai UUIDv7 klien sebagai PK; tabel `idempotency_key UNIQUE(tenant_id,key)` + hash request + respons tersimpan; key sama dengan body beda → 422. Retensi ≥ durasi offline maksimal + 7 hari. Nomor struk `OUTLET-DEVICE-seq`. Simpan `client_created_at` + `server_received_at`; tanggal bisnis ikut shift, bukan jam perangkat.
- **Koneksi & ops (DevOps):** pool app 10 + pg-boss 3 + tanpa listener (NOTIFY ditunda) → <15 per instance. `/health` (liveness, tanpa DB) + `/ready` (ping DB + versi migrasi). Env divalidasi Zod saat startup (gagal = tidak boot). Role: `migrator` (owner), `app`, `sys_relay`.
- **Estimasi (PM):** kerangka (Nest/Fastify, Drizzle, role + RLS + `withTenant`, auth, `@RequiresModule`, template test isolasi, CI test) ±6–7 hari kerja 1 dev (P). Idempotensi + outbox minimal + test muat dalam 1 minggu **setelah** kerangka jadi.

## 3. Stack final backend (startup)
| Komponen | Pilihan | Status |
|---|---|---|
| Runtime / framework | Node 22 LTS, NestJS + Fastify | Hari-1 |
| DB / akses | PostgreSQL 16 (RDS Jakarta, direct), Drizzle versi exact, migrasi SQL di-review | Hari-1 |
| Isolasi tenant | `withTenant` + `set_config(...,true)`, `FORCE RLS`, role `migrator`/`app`/`sys_relay` | Hari-1 |
| Kontrak | Zod v4 di `packages/contracts`, OpenAPI untuk dokumentasi | Hari-1; orval tunda sampai ada klien non-TS |
| Auth | JWT (jose) + refresh berotasi + argon2id + PIN kasir | Hari-1; SSO/OAuth tunda |
| Flag modul | `tenant_module` + `@RequiresModule` + dependency matrix di contracts | Hari-1; UI aktivasi tunda (seed/admin) |
| Jobs / outbox | pg-boss di proses API; outbox minimal + handler dedupe `UNIQUE(event_id,handler)` | Hari-1; worker terpisah saat API >1 instance |
| Realtime | SSE + heartbeat + `?since=cursor`; event-emitter post-commit | Hari-1 (KDS); LISTEN/NOTIFY saat >1 instance |
| Uang / angka | Tipe `Rupiah` bigint branded, modul pajak/SC | Hari-1; lib desimal (HPP Moving Average) saat MOD_INVENTORY |
| Idempotensi, audit | Tabel idempotensi; audit & ledger append-only (tanpa GRANT UPDATE/DELETE) | Hari-1 |
| Payment | 1 provider, webhook bersignature + idempoten | Minggu 4–6 |
| Observability | pino (request_id, tenant_id) + Sentry free | Hari-1; OTel tunda |
| Test / batas modul | Vitest + Testcontainers PG16; dependency-cruiser | Hari-1 |
| Redis, PgBouncer, replika | — | Tunda sampai >1 instance API / >100 koneksi |

## 4. Keputusan pemilik produk (urut prioritas)
1. **Hosting & residensi data:** AWS Jakarta (C, rekomendasi) vs Railway+Neon SG; plus persetujuan billing.
2. **Model payment:** BYO-keys per tenant vs platform (xenPlatform), dan Midtrans vs Xendit. Ini menentukan skema kredensial dan alur KYC.
3. **Batas offline:** durasi (usul: 1 shift/8 jam) dan transaksi yang diizinkan (usul: order + tunai saja, tanpa void).
4. **Stok sederhana di Fase 1?** Jika ya, outbox `OrderPaid → potong stok` dan `numeric(14,4)` masuk sprint awal (±3–4 hari).
5. **Kebijakan pajak default:** harga include/exclude PB1, SC kena PB1, dan pembulatan tunai.
6. **Jadwal Fase 1:** 6 minggu dengan scope pangkasan PM, atau 8–9 minggu dengan scope penuh.
