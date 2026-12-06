# Keputusan Final — Seduhin (Modular Multi-Tenant Cafe ERP)
_Berlaku per 2026-12-01, diperbarui 2026-12-02 (ADR-001, model cetak), 2026-12-04 (koreksi fakta cetak iPad §3), 2026-12-06 (ADR-003 POS offline, §3/§5). Hanya berisi keputusan yang sudah fix. Draf riset dan anggaran yang sudah tidak berlaku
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

## 2. Produk
| Topik | Keputusan |
|---|---|
| Nama kerja | **Seduhin** (bisa diganti nanti). Domain `seduhin.biz.id` — tersedia per cek RDAP PANDI 2026-12-01 |
| Subdomain | `app.` (staf: POS/KDS/backoffice), `order.` (QR pelanggan), `api.` |
| Pilot | **1 outlet dulu**, maks **3 outlet / 1–2 brand** selama pilot (kapasitas founder solo + server rumah) |
| Fase 1 (sekarang) | Lapisan platform, CORE_IAM, CORE_DEVICE (perangkat, pairing, cetak), CORE_CATALOG, CORE_POS, CORE_SHIFT, CORE_REPORT, MOD_TABLE_QR, MOD_KDS |
| Fase 2–3 | Inventory, procurement, CRM, delivery, accounting: **setelah klien berbayar pertama** |

## 3. Perangkat POS: tablet Android **dan** iPad
| Hal | Android (Chrome, PWA) | iPad (Safari, PWA) |
|---|---|---|
| Kasir, KDS, backoffice | Ya | Ya |
| Offline order + tunai (ADR-003) | Ya | Ya, **hanya di app Home Screen** (standalone + `persist()`); di tab Safari order hanya online |
| Cetak struk/tiket | Langsung ke printer ESC/POS via Web Bluetooth/WebUSB | iOS tidak punya Web Bluetooth/USB → cetak otomatis/tanpa ketukan (struk otomatis, tiket stasiun, laporan shift) lewat **Print Station** (perangkat Android di outlet yang menerima job dari server). AirPrint hanya untuk cetak yang diketuk di iPad itu: tombol "Cetak" setelah lunas + dialog Safari. Safari memblokir cetak otomatis; panggil `window.print()` sinkron di handler ketukan (blokir cetak otomatis: [Apple Developer Forums 87624](https://developer.apple.com/forums/thread/87624); gestur hilang setelah kerja async: [WebKit bug 225559](https://bugs.webkit.org/show_bug.cgi?id=225559)); diuji di iPad nyata (AC G1-10) |
| App native iOS | Tidak perlu | Ditunda sampai ada klien berbayar (Apple Developer Program berbayar) |

Syarat pilot dengan iPad: outlet punya minimal 1 perangkat Android (tablet/HP lama) sebagai Print Station.

Catatan cetak: Print Station Bluetooth perlu **1 ketukan "Hubungkan"** setiap halaman dimuat ulang, atau pakai printer
USB lewat kabel OTG. Saat internet/server mati, POS mencetak langsung ke printer yang tersambung (Android BT/USB, iPad
AirPrint lewat ketukan "Bayar"); **iPad tanpa printer AirPrint tidak bisa mencetak saat offline**. Detail: ARCHITECTURE §7b.

## 4. Aturan fitur
- **KDS**: bagian dari modul `MOD_KDS`. Tiap stasiun (bar/dapur) dikonfigurasi per outlet: **layar**, **tiket cetak**, atau **keduanya**.
- **Pajak & service charge dapat dikustom per outlet**: harga include/exclude PB1, tarif PB1, tarif SC, SC kena PB1 atau tidak, dasar SC (setelah/sebelum diskon), pembulatan tunai (nonaktif/ke bawah, kelipatan). Default outlet baru: exclude, PB1 10%, SC 0% dari subtotal setelah diskon, tanpa pembulatan.
- **Kebijakan yang bisa berbeda antar kafe adalah setelan** dengan default (daftar lengkap: `docs/data/ERD.md` §5 Katalog setelan).
- **Payment (BYO-keys)**, tiap kafe memakai akun sendiri; MDR ditanggung kafe:
  1. Fase 1: Tunai + **QRIS statis / EDC milik kafe** (dicatat manual, dikonfirmasi kasir) — tanpa integrasi.
  2. Integrasi pertama: **Midtrans** (QRIS dinamis + webhook) lewat adapter `PaymentProvider`.
  3. Xendit menyusul memakai adapter yang sama bila ada kafe yang memintanya.

## 5. Stack
| Lapisan | Pilihan |
|---|---|
| Bahasa / repo | TypeScript, Node 22 LTS, pnpm workspaces + Turborepo |
| Backend | NestJS (Fastify), modular monolith, satu module per modul ERP |
| Database | PostgreSQL 16 + Drizzle (versi exact), satu schema per modul, RLS + `FORCE RLS` |
| Events / jobs | Outbox minimal + relay tunggal + pg-boss di proses API; dependensi modul = DAG berakar di core (ADR-001) |
| Realtime | SSE + heartbeat + catch-up `?since=<seq>` (nomor urut dari relay, ADR-001) |
| Auth | Built-in: JWT 15 mnt + refresh berotasi + argon2id + PIN kasir |
| Kontrak | Zod v4 di `packages/contracts`, diimpor langsung frontend |
| Frontend | React 19 + Vite, TanStack Router/Query, Tailwind v4 + shadcn/ui. 2 app: `apps/staff`, `apps/order` |
| Offline POS | **ADR-003**: local-first order tunai (antrean Dexie, UUIDv7 = idempotency key), server menghitung ulang harga dari riwayat snapshot, buka shift dan login PIN dengan syarat ARCHITECTURE §7, cetak ke printer tersambung. PWA `vite-plugin-pwa` tanpa cache `/api`. Tanpa QRIS, void/refund, tutup shift, open bill saat offline |
| Testing | Vitest, Testcontainers (Postgres asli), Playwright smoke (Chrome Android + Safari iPad) |
| **Tidak dipakai / ditunda** | orval, LISTEN/NOTIFY (sampai >1 instance), Redis, PgBouncer, Kubernetes |

## 6. Infrastruktur
| Tahap | Topologi | Biaya |
|---|---|---|
| **Uji coba & pilot (sekarang)** | PC/laptop founder (Ubuntu, Docker Compose: API + Postgres) → **Cloudflare Tunnel bernama** (dibuat via CLI `cloudflared`, tanpa onboarding Zero Trust) → `api.seduhin.biz.id`. Frontend di **Cloudflare Pages**. Backup: WAL-G ke disk USB + `pg_dump` harian → Google Drive via **rclone dengan OAuth client sendiri** (consent screen *In production*) | Domain Rp9.900 th-1 + listrik ±Rp15rb/bln |
| **Klien pertama membayar** | Pindah ke VPS lokal **Biznet Gio NEO Lite** (bayar transfer), Compose & tunnel sama; server rumah jadi staging + salinan backup | Rp80–109rb/bln |
| **Klien besar** | AWS Jakarta (Lightsail + RDS PostgreSQL, PITR) saat >20 outlet, DB >3 GB, CPU p95 >60%, atau data wajib di Jakarta | ±Rp0,9–1 jt/bln |

Sprint 0/E1 boleh memakai **quick tunnel** tanpa domain, dengan satu origin (staff + API di path `/api`). Domain wajib
ada sebelum story SSE/offline/pairing pertama; kapan dibeli: menunggu pemilik.
Migrasi DB berjalan sebagai `migrator` tanpa superuser (portabel ke RDS; DoD di `docs/plan/METODE.md`).

Syarat wajib sebelum data kafe nyata masuk: uji restore backup lulus. Kafe pilot diberi tahu bahwa server berada di mesin pribadi tanpa SLA.

## 7. Metode kerja (detail: `docs/plan/METODE.md`)
- AI-driven development: spec → kontrak → test → implementasi → verifikasi; sprint 1 minggu; story ≤1 hari agen.
- **Semua proses bisnis BP-01..09 + ERD konseptual semua modul jelas dulu**; detail ERD/story *just-in-time*.
- Sprint 0 = sprint belajar (`docs/plan/SPRINT-00.md`). Gerbang metode minggu 2, gerbang scope minggu 4.
- Review pemilik ±1 jam/hari. Target pilot ±minggu 8–10; urutan pangkas scope disetujui (QR self-order → KDS tiket saja → laporan rekap harian).
- Pagar mesin: CI + hook `.claude/settings.json` (file test/CI/lint yang sudah di-commit hanya bisa diubah dengan persetujuan pemilik; quality gate saat agen selesai).
- Setiap agen meriset dan berpikir sendiri dari banyak sumber; supervisor mereview keputusan dengan riset, bukan hanya kode.

## 8. Urutan belanja saat klien pertama membayar
1. VPS Biznet Gio (Rp80–109rb/bln)
2. Merek "Seduhin" kelas 42, tarif UMK (Rp500rb) — sebelum itu cek nama di PDKI (gratis)
3. Domain `.com` bila perlu (±Rp210rb/th)
4. Perangkat uji sendiri: printer thermal 80 mm + 58 mm (±Rp0,95 jt); tablet hanya bila outlet belum punya
5. Apple Developer Program, hanya bila Print Station/AirPrint tidak cukup untuk klien iPad

Aturan teknis wajib (RLS, uang `bigint`, idempotensi, audit, test isolasi tenant) ada di `CLAUDE.md`.
