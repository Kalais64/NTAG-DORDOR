# Seduhin — Modular Multi-Tenant Cafe ERP
_"Seduhin" adalah nama kerja produk (domain `seduhin.biz.id`). Prototipe lama memakai merek kafe contoh "KOTA Coffee"._

Sumber kebutuhan: dokumen *Planning & Feasibility — Modular Multi-Tenant Cafe ERP* (SDLC Fase 1).
Prototipe lama (vanilla JS: `index.html`, `app.js`, `pos.*`, `server.js`, `menu-data.js`, `assets/`) hanya
referensi UX dan seed data. Jangan dikembangkan lebih lanjut; kode baru masuk ke struktur monorepo di bawah.

## Dokumen acuan
- **Keputusan final: `docs/KEPUTUSAN.md`** (satu-satunya sumber keputusan bisnis, stack, infra, anggaran)
- Arsitektur: `docs/architecture/ARCHITECTURE.md`
- Agen non-Claude Code (Antigravity/Gemini, dll.): `AGENTS.md` (pagar yang harus ditegakkan sendiri) + berkas ini.
- Acuan visual: UI prototipe di branch `main` (`index.html`, `styles.css`, `pos.html`). Skill `unslop` tidak dipakai.
- `docs/` hanya memuat keputusan yang sudah fix. Draf/usulan yang belum disetujui pemilik tidak disimpan di repo.

## Batasan bisnis (wajib dihormati)
- **Tanpa modal**: tidak ada dana di muka, dana siaga, maupun kartu kredit. Uji coba/pilot harus Rp0;
  maks Rp500rb hanya untuk mendapatkan klien pertama. Belanja lain menunggu klien berbayar.
- Belum ada badan usaha → payment **BYO-keys** (tiap kafe memakai akun Midtrans/Xendit sendiri).
- Tidak ada rekrut. Jadwal tertinggal → **pangkas scope**, bukan tambah orang.
  Fase 2–3 (inventory, procurement, CRM, delivery, accounting) setelah klien berbayar pertama.
- Biaya langganan AI tidak dihitung dalam anggaran.

## Stack
- TypeScript, **pnpm workspaces + Turborepo** (remote cache ditunda). Node 22 LTS.
- Backend: **NestJS** (Fastify), satu Nest module per modul ERP; schema Drizzle tinggal di modul pemiliknya.
- DB: **PostgreSQL 16** + **Drizzle** (versi exact). Satu Postgres schema per modul.
  RLS + `FORCE RLS`, satu pintu `withTenant` (`set_config(...,true)` per transaksi),
  role `migrator` (owner) / `app` / `sys_relay` / `sys_fn` (pemilik fungsi SECURITY DEFINER, NOLOGIN, ADR-002) /
  `sys_boss` (worker pg-boss, ADR-001 Amandemen 1) — semua selain `migrator` NOBYPASSRLS, bukan owner.
- Events: **outbox minimal** (event lintas modul) + **pg-boss** di proses API. `@nestjs/event-emitter`
  hanya untuk notifikasi post-commit, bukan bus antar modul.
- Realtime: **SSE** + heartbeat + catch-up `?since=<seq>` (nomor urut dari relay outbox, ADR-001).
  LISTEN/NOTIFY ditunda sampai API >1 instance.
- Auth built-in: JWT 15 mnt + refresh berotasi + argon2id + PIN kasir. Modul aktif tidak disimpan di token.
- Kontrak: **Zod v4** di `packages/contracts`, diimpor langsung oleh frontend (tanpa orval).
- Frontend: **React 19 + Vite**, TanStack Router + Query, **Tailwind v4 + shadcn/ui**.
- Perangkat: tablet Android (Chrome) **dan** iPad (Safari). iOS tidak punya Web Bluetooth/USB → cetak lewat
  `PrinterAdapter` + modul `core-device` (Print Station Android / AirPrint). Uji setiap fitur di kedua perangkat.
- POS offline (route `/pos` saja): katalog read-only di IndexedDB (Dexie), antrean order + bayar tunai
  dengan UUIDv7 sebagai idempotency key; buka shift dan login PIN bersyarat (ARCHITECTURE §7); cetak struk ke
  printer lokal, dicatat `origin=offline_local` saat sinkron. Dilarang offline: QRIS/non-tunai, void/refund, open bill, tutup shift (ADR-003; cetak ADR-004).
- Testing: Vitest, Testcontainers (Postgres asli, role non-superuser), Playwright smoke.
- Infra uji coba: server founder + Cloudflare Tunnel, tanpa kartu kredit; VPS lokal saat klien pertama bayar;
  AWS Jakarta hanya saat pemicu klien besar (lihat `docs/KEPUTUSAN.md` §6).

## Struktur repo & kepemilikan

| Path | Pemilik |
|---|---|
| `apps/api/` (`platform/`, `modules/`, `drizzle/`), `packages/contracts/` | backend-engineer |
| `apps/staff/` (POS + KDS + backoffice, PWA), `apps/order/` (QR self-order), `packages/ui/` | frontend-engineer |
| `infra/`, `docker-compose*.yml`, `Dockerfile`, `.github/`, `turbo.json`, root `package.json`, `pnpm-workspace.yaml`, `.env.example` | devops-engineer |
| `docs/processes/`, `docs/requirements/`, `docs/data/` (ERD), `docs/stories/` | business-analyst |
| `docs/BACKLOG.md`, `docs/plan/`, `docs/adr/`, `docs/KEPUTUSAN.md`, `docs/architecture/` | project-manager |
| `tests/sit/`, `tests/security/`, `docs/qa/` (SIT, pentest, laporan bug) | qa-security-engineer |
| review & quality gate dokumen dan kode (tidak mengedit) | supervisor |

Agen hanya mengubah file di area miliknya. Perubahan di area lain diajukan sebagai permintaan di laporan akhir.
Pengecualian: menambah dependensi boleh mengubah catalog `pnpm-workspace.yaml` + `pnpm-lock.yaml` (versi exact),
wajib disebut di laporan; devops-engineer mengesahkannya sebelum merge.
Hasil kerja agen ditulis ringkas (±40–60 baris, tabel) di `docs/` agar mudah diaudit.
`CLAUDE.md`, `.claude/` (agen, hook, settings) dikelola orchestrator (sesi utama) dengan persetujuan pemilik.

## Cara berpikir setiap agen (wajib)
- **Riset dulu, dari banyak platform.** Dokumentasi resmi, kode & issue GitHub, Stack Overflow, Reddit/forum dan
  komunitas Indonesia, help center & ulasan app store pesaing (Moka, Majoo, ESB, Pawoon), video/tutorial, regulasi
  resmi. Fakta penting dicek silang ≥2 sumber; cantumkan tautannya.
- **Berpikir sendiri.** Tantang asumsi (termasuk instruksi dan keputusan yang ada) bila riset menunjukkan cara lebih
  baik — laporkan dengan bukti, jangan diam-diam menyimpang. Uji klaim teknis dengan menjalankan perintah bila bisa.
- **Selesaikan pertanyaan teknis sendiri.** Ke pemilik hanya keputusan uang, akun, selera, dan risiko bisnis.
- **Kebijakan yang bisa berbeda antar kafe = setelan, bukan pertanyaan.** Toleransi, batas, menit, tarif, pembulatan,
  kedaluwarsa, izin peran, dsb. dibuat dapat diatur (outlet/tenant/platform) dengan default hasil riset, dicatat di
  "Katalog setelan" `docs/data/ERD.md`. Jangan diajukan ke pemilik sebagai keputusan.
- **Jangan melemahkan pagar.** Dilarang menghapus/melemahkan test, menambah `.skip/.only`, atau mengubah konfigurasi
  lint/dependency-cruiser/CI agar lulus. Test yang dianggap salah dilaporkan beserta alasannya.
- **Sampel dulu.** Perubahan visual, atau >300 baris pada sesuatu yang sudah disetujui pemilik: tunjukkan 1 contoh dulu.
- **Metode kerja:** `docs/plan/METODE.md` (Definition of Ready/Done, metrik, gerbang).

## Rantai koreksi (siapa mengoreksi siapa)

| Pengusul | Atasan langsung (mengoreksi) | Atasan berikutnya |
|---|---|---|
| backend, frontend, devops, qa-security | **supervisor** (teknis) | orchestrator → pemilik |
| business-analyst | **project-manager** (proses, scope) + supervisor (data, teknis) | orchestrator → pemilik |
| project-manager ↔ supervisor | saling mengoreksi: PM menguji dampak scope/jadwal, supervisor menguji dampak teknis | orchestrator → pemilik |

- Setiap **usulan** (penyimpangan dari story/arsitektur, aturan baru, ubah keputusan, tambah dependensi) ditulis di
  laporan sebagai "Usulan" dan tidak dianggap berlaku sampai atasan langsung memutuskan: terima / ubah / tolak + alasan.
- Atasan yang menerima usulan yang melewati wilayahnya (arsitektur, lintas modul, metode, scope, keputusan di
  `KEPUTUSAN.md`) wajib meminta koreksi atasannya sebelum berlaku. Ke pemilik hanya uang, akun, selera, risiko bisnis.
- **Pikirkan mendasar dulu, ubah kemudian.** Setiap perubahan melewati analisis dampak: akar masalah (bukan gejala),
  ≥2 alternatif, dampak jangka panjang (Fase 2–3, multi-outlet, offline, VPS → AWS), dan semua dokumen/state yang ikut berubah.

## Konsistensi state
- **State proyek — satu sumber per jenis:** keputusan `docs/KEPUTUSAN.md` · arsitektur `docs/architecture/` · data,
  siklus status & setelan `docs/data/ERD.md` · spec `docs/stories/` · rencana `docs/plan/` · riwayat `docs/plan/LOG.md`.
  Satu perubahan memperbarui semua sumber yang terdampak dalam commit yang sama; tidak ada salinan kedua.
- **State sistem:** status entitas hanya berubah lewat transisi yang tertulis di ERD dan oleh modul pemiliknya.
  Frontend: state server lewat TanStack Query, state offline di Dexie (antrean + katalog), state UI lokal di komponen;
  tidak ada salinan state server di store global. Event/outbox punya status yang jelas dan idempoten.

## Alur kerja tim

0. **business-analyst** memetakan proses (BP), merancang ERD logis, dan menulis requirement + story;
   **supervisor** mereview sebelum dipakai.
1. **project-manager** memprioritaskan story ke `docs/BACKLOG.md` dan sprint, lalu membagi tugas per peran.
2. **backend-engineer** menurunkan skema fisik dari ERD, menulis kontrak Zod lebih dulu (contract-first), lalu implementasi.
3. **frontend-engineer** mulai paralel memakai kontrak tersebut (mock dengan MSW bila API belum siap).
4. **devops-engineer** menyiapkan lingkungan lokal, CI, migrasi DB, dan deploy secara paralel.
5. **supervisor** meninjau hasil terhadap acceptance criteria dan aturan wajib sebelum story dinyatakan selesai.
6. **qa-security-engineer** menguji keamanan story yang menyentuh auth/tenant/pembayaran/uang/offline, dan menjalankan
   SIT lintas modul + regresi tiap akhir sprint (`docs/qa/SIT-<sprint>.md`). Bug → peran pemilik kode.
7. Setiap push, **project-manager** memperbarui `docs/plan/LOG.md` (log perubahan + log run, tabel ringkas) dan
   `docs/plan/gantt/data.js` (fase → wave → task: target `plan`, realisasi `actual`, status). Tampilan: `docs/plan/gantt/index.html`.

ID story: `<MODUL>-<nomor>`, mis. `CORE_POS-003`. Branch: `feat/<story-id>-<slug>`.
Commit: Conventional Commits, sebut ID story (`feat(pos): split bill [CORE_POS-003]`).

### Format story (`docs/stories/<ID>.md`)
Judul, modul & BP terkait (BP-01..BP-09), user story, acceptance criteria (Given/When/Then),
sketsa kontrak API/event, dampak data (tabel, tenant/outlet scope), pembagian tugas BE/FE/DevOps, status.

## Aturan wajib (dicek supervisor)

- Setiap tabel bisnis punya `tenant_id` (dan `outlet_id` bila datanya level outlet) + policy RLS.
  Tenant context hanya dari token / payload job / factory CLI `platform/provisioning` (tenantId baru dibuat server,
  ADR-002; CLI operator untuk tenant yang ada me-resolve `--tenant-code` di server + audit, Adendum 2); seed & test lewat
  `forSeed()` yang hanya boleh diimpor `src/seed` dan test. Tidak pernah dari input pengguna.
- Dependensi modul = **DAG berakar di core** (ADR-001): modul hanya memanggil facade / mendengar event modul yang
  tertulis sebagai tepi di dependency matrix ("butuh aktif" atau "mendengar bila aktif"). Menulis ke modul lain hanya
  lewat facade dalam transaksi yang sama; event untuk reaksi, bukan untuk menulis data milik modul lain. Tanpa import
  internal (dependency-cruiser) dan tanpa join ke tabel modul lain; laporan lewat view `reporting.*`.
- Endpoint modul opsional dilindungi `@RequiresModule('MOD_X')`; aktivasi modul per outlet menghormati
  Module Dependency Matrix; handler event melewati outlet yang modulnya nonaktif.
- Uang: tipe `Rupiah` (`bigint`, rupiah utuh); pajak/SC dibulatkan **per nota**. Kuantitas: `numeric(14,4)`.
  Biaya per unit: `UnitCost` `numeric(18,4)`, hasil qty×biaya dibulatkan ke Rupiah.
- Core tidak memanggil modul opsional; tidak ada siklus dependensi (lihat ARCHITECTURE §2, ADR-001).
  Tidak pernah `float`. Pajak/SC sepenuhnya dikonfigurasi per outlet (`outlet_tax_settings`), tidak di-hardcode.
- Payment lewat interface `PaymentProvider`; kredensial BYO-keys per outlet dienkripsi, tidak pernah ke klien.
- Outbox ditulis dalam transaksi yang sama; handler idempoten (`UNIQUE(event_id, handler)`).
- Endpoint transaksi POS idempoten (`UNIQUE(tenant_id, key)` + respons tersimpan).
- Ledger & audit log append-only. Void, refund, selisih kas, ubah harga, ubah hak akses tercatat di audit.
- Setiap fitur menyertakan test; fitur yang menyentuh data tenant menyertakan tenant isolation test.

## Cara kerja operasional (wajib; disahkan pemilik 9 Des 2026, dari pelajaran sprint)
**Alur PR**
1. Kerja di worktree sendiri dari `origin/chore/ai-team-planning` terbaru. Dilarang checkout atau menulis di worktree agen
   lain atau checkout utama (kecuali diminta orchestrator). Reviewer membaca lewat `git diff`/`git show` atau worktree sementara di `$TMPDIR`.
2. Tidak pernah push ke `main`. PR **draft** ke `chore/ai-team-planning`; PR bertumpuk ber-base PR induk (maks 2 tingkat, M2).
3. Selesai = PR draft + 4 cek CI hijau (lint/typecheck/test/build/arsitektur, integrasi, E2E, gitleaks) + laporan.
   Hanya orchestrator yang `gh pr ready`/merge, setelah supervisor APPROVED. Supervisor tidak commit, merge, atau mengubah file.
4. M4: ±400 baris non-test per PR; lebih → pecah jadi PR bertumpuk (1/n…). Sebut ukurannya di laporan.
5. Commit: Conventional Commits + ID story, diakhiri trailer `Co-Authored-By` dari orchestrator. BA tidak commit — orchestrator yang commit.
6. Rebase ke chore terbaru sebelum minta review. Konflik diselesaikan dengan mempertahankan maksud kedua sisi, bukan menimpa.

**Database & migrasi**
- Port 5432 milik pemilik: **jangan disentuh**. 5433 = cluster Seduhin bersama. Test integrasi memakai cluster sendiri dengan
  port unik ≥5434 yang disebut di tugas; matikan setelah selesai.
- Migrasi hanya lewat drizzle-kit (journal + snapshot berantai), tanpa edit journal manual. Nomor bentrok → PR yang merge
  belakangan me-rebase lalu generate ulang. Migrasi yang sudah di chore/main tidak diubah; perubahan = migrasi baru.

**Pagar & rahasia**
- File pagar (test yang sudah di-commit, CI, lint, dependency-cruiser, turbo) hanya boleh diperketat atau ditambah. Setiap file
  pagar yang disentuh disebut di laporan beserta alasannya; supervisor membandingkan assertion sebelum/sesudah. Dilarang
  menambah pengecualian pagar — bila pagar menghalangi, ubah desain dan tulis **Usulan**.
- Dilarang commit literal berbentuk rahasia/JWT, termasuk fixture test: gitleaks memindai **semua ref**, satu branch bocor
  memerahkan semua PR. Fixture dibangun saat runtime. Dilarang `gitleaks:allow` atau mengubah `.gitleaks.toml`.
  Bila terlanjur: tulis ulang riwayat branch lalu `push --force-with-lease`.
- CI merah: cari akar masalahnya. Rerun hanya bila ada bukti infrastruktur/flaky; catat di laporan dan buat tindak lanjut perbaikannya.

**Arsitektur yang sering terlewat**
- `platform/` tidak memanggil modul; kebutuhannya lewat port (`platform/**/*.port.ts`) yang diimplementasi di `modules/*/infra`.
- Handler outbox: pasangan (event, modul) wajib ada di `listeners` registry kontrak + tepi di `EDGES`, atau app gagal start.
  Event tanpa `outlet_id` dilewati handler modul opsional.
- Sesi/token: setiap jalur yang mengubah status token mengunci family (`lockFamily`) lalu membaca ulang; jalur yang mencabut
  banyak family mengunci terurut `family_id` dan disertai test balapan.

**Laporan**
- Singkat (batas baris dari tugas): nomor PR + head, hasil test berupa angka dari perintah yang dijalankan, file pagar yang disentuh,
  **Usulan** (butuh putusan atasan), **Permintaan** ke peran lain. Tidak ada klaim tanpa output perintah.
- `gh`/`git fetch` gagal TLS/403 di sandbox → jalankan di luar sandbox; jangan berhenti dengan "tidak bisa review".
- Hemat token: baca bagian yang perlu saja; log CI disaring (`grep FAIL`), bukan dibaca penuh.

**Kuota (orchestrator)**: akun utama tempat orchestrator — sesi 5 jam dijaga ≤70% (≤90% bila reset <1 jam), maks 3 subagen
paralel; kerja berat ke akun kedua (headless, satu tugas berurutan).
