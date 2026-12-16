// Data Gantt Seduhin — satu-satunya file yang diubah saat update progres (orchestrator/PM, setiap push).
// Struktur: fase → wave (= sprint di dalam fase) → task.
//   plan:   target  [mulai, selesai]  (ISO) atau planW: [mgAwal, mgAkhir] (minggu ke-1 = 1 Des 2026)
//   actual: realisasi [mulai, selesai] ; selesai = null bila masih berjalan ; kosong bila belum mulai
//   status: done | active | review | todo | waiting (menunggu pemilik/hambatan) | cut (kandidat pangkas)
window.SEDUHIN_GANTT = {
  updated: '2026-12-16 00:00',
  // Checkpoint terakhir yang SELESAI (merge ke chore) + yang sedang dikerjakan — dibaca di header Gantt.
  lastStep: '15 Des: SIT-01 LULUS bersyarat (#112), impor CSV modifier (#110), fix harga POS basi (#113), story modifier & diskon (#109), kelola staf lengkap BE+FE+uji keamanan (#92/#93/#100/#101/#103/#104), katalog CSV ekspor (#108), E2E backoffice API nyata (#107); 14 Des: ganti sandi lengkap (#97/#98), fix CORS (#105), data demo (#106)',
  nextSteps: 'Impor CSV (#110/#118) + halaman katalog (#114/#115) + uji keamanan CSV (#117); modifier di kasir: resolveModifiers (#116) + sheet FE; SIT-01 (#112); story open bill/QRIS/void/refund (#111)',
  start: '2026-12-01',
  weeks: 40,

  // Tanpa hari libur: tim AI bekerja terus sampai kuota token habis.
  bands: [],

  milestones: [
    { label: 'E2E lokal E1 (tercapai 4 Des)', date: '2026-12-04', status: 'done' },
    { label: 'Gerbang metode (hijau bersyarat: E3)', date: '2026-12-05', status: 'done' },
    { label: 'Gerbang scope', date: '2026-12-28', status: 'todo' },
    { label: 'Go-live pilot tentatif 27 Jan–2 Feb (mg 9; pangkas QR; gerbang scope 28 Des)', date: '2027-01-27', status: 'waiting' },
    { label: 'Klien berbayar pertama', date: '2027-03-01', status: 'todo' },
  ],

  decisions: [
    { q: 'Beli domain seduhin.biz.id (Rp9.900) — boleh kapan saja, dilakukan pemilik; prioritas E2E lokal', since: '2026-12-02' },
    { q: 'Harga langganan & cara tagih (sebelum klien berbayar)', since: '2026-12-02' },
  ],

  phases: [
    {
      id: 'p0', name: 'Fase 0 · Sprint 0 — belajar & E1',
      waves: [
        {
          id: 'W0.1', name: 'Pemahaman bisnis', tasks: [
            { name: 'Tim agen AI, metode, hooks', owner: 'Orchestrator', plan: ['2026-12-01', '2026-12-01'], actual: ['2026-12-01', '2026-12-01'], status: 'done', progress: 100 },
            { name: 'Peta proses BP-01..09', owner: 'BA', plan: ['2026-12-01', '2026-12-04'], actual: ['2026-12-01', '2026-12-02'], status: 'done', progress: 100, note: '105 aturan bisnis, 76 langkah' },
            { name: 'ERD konseptual + katalog setelan', owner: 'BA', plan: ['2026-12-01', '2026-12-04'], actual: ['2026-12-01', '2026-12-02'], status: 'done', progress: 100, note: '94 entitas, traceability bersih' },
            { name: 'Persetujuan BP & ERD', owner: 'Pemilik', plan: ['2026-12-04', '2026-12-07'], actual: ['2026-12-02', '2026-12-02'], status: 'done', progress: 100 },
          ],
        },
        {
          id: 'W0.2', name: 'Fondasi & spesifikasi', tasks: [
            { name: 'Monorepo, CI, infra server rumah', owner: 'DevOps', plan: ['2026-12-01', '2026-12-04'], actual: ['2026-12-01', '2026-12-02'], status: 'done', progress: 100 },
            { name: 'Story E1 (9 story + seed)', owner: 'BA', plan: ['2026-12-03', '2026-12-04'], actual: ['2026-12-02', '2026-12-02'], status: 'done', progress: 100, stories: ['PLATFORM-001..003', 'CORE_IAM-001', 'CORE_CATALOG-001', 'CORE_SHIFT-001', 'CORE_POS-001..003'] },
            { name: 'ROADMAP, ADR-001, ADR-002', owner: 'PM + Supervisor', plan: ['2026-12-02', '2026-12-03'], actual: ['2026-12-02', '2026-12-02'], status: 'done', progress: 100, note: 'Adendum 1 diralat (advisory lock, SET ROLE, ON CONFLICT); pangkas U1–U5 final; hitung ulang ±48 story' },
            { name: 'Perbaikan UI responsif prototipe', owner: 'Frontend + QA', plan: ['2026-12-02', '2026-12-03'], actual: ['2026-12-02', '2026-12-02'], status: 'done', progress: 100, note: 'Major 130 → 0; disetujui pemilik ("UI ok"), merged 456da89' },
            { name: 'Database lokal Postgres 16 (port 5433, tanpa Docker)', owner: 'DevOps', plan: ['2026-12-02', '2026-12-03'], actual: ['2026-12-02', '2026-12-03'], status: 'done', progress: 100, note: 'Keputusan pemilik: Postgres Homebrew; cluster terpisah dari 5432 milik pemilik' },
          ],
        },
        {
          id: 'W0.3', name: 'E1 — fitur tipis (target E2E lokal 6 Des)', tasks: [
            { name: 'CORE_POS-001 pajak & service charge', owner: 'Backend', plan: ['2026-12-02', '2026-12-03'], actual: ['2026-12-02', '2026-12-04'], status: 'done', progress: 100, stories: ['CORE_POS-001'], note: 'Merged (0df19ed); total C-1 Rp80.500 & SINAR Rp89.000 terbukti di E2E + uji keamanan QA 4 Des' },
            { name: 'Kontrak API E1 + fixture (contract-first)', owner: 'Backend', plan: ['2026-12-02', '2026-12-03'], actual: ['2026-12-02', '2026-12-02'], status: 'done', progress: 100, stories: ['CORE_CATALOG-001'], note: 'APPROVED supervisor, merged 80a2f1e. Tindak lanjut: snapshot pajak respons non-strict (dikerjakan di PLATFORM-001)' },
            { name: 'PLATFORM-001 tenancy + RLS', owner: 'Backend', plan: ['2026-12-03', '2026-12-03'], actual: ['2026-12-03', '2026-12-03'], status: 'done', progress: 100, stories: ['PLATFORM-001'], note: '994444d: 3 test pagar ditambah, 10/10 mutan RLS tertangkap, 21/21 test integrasi (diverifikasi orchestrator). Merge menunggu CI hijau (perlu izin PR pemilik). Seed pindah ke PLATFORM-004 Merged ke chore lewat PR #4 (4 Des)' },
            { name: 'PLATFORM-002 schema catalog/pos/shift', owner: 'Backend', plan: ['2026-12-04', '2026-12-04'], actual: ['2026-12-03', '2026-12-04'], status: 'done', progress: 100, stories: ['PLATFORM-002'], note: 'APPROVED; syarat merge selesai (c34def3). Draft PR #1 (berisi PLATFORM-001+002) dibuka untuk CI. Merge setelah CI hijau + urutan migrasi Merged ke chore lewat PR #4 (4 Des)' },
            { name: 'PLATFORM-004 provisioning + seed E1 (syarat E2E)', owner: 'Backend', plan: ['2026-12-03', '2026-12-04'], actual: ['2026-12-03', '2026-12-04'], status: 'done', progress: 100, stories: ['PLATFORM-004'], note: 'APPROVED isi (851 baris diterima sebagai pengecualian fondasi). Blocker integrasi F1 (depcruise seed) → orchestrator setuju pengecualian sempit seed → infra/schema. Follow-up: CLI ke Nest, ledger izin peran (sebelum modul opsional pertama) Merged ke chore lewat PR #4 (4 Des)' },
            { name: 'Integrasi platform E1 (001→003→002→004, migrasi 0004–0006) + seed bagian 1+2', owner: 'Backend', plan: ['2026-12-04', '2026-12-04'], actual: ['2026-12-04', '2026-12-04'], status: 'done', progress: 100, note: 'Masuk chore lewat PR #4 (PR #3 ditutup karena tercakup)' },
            { name: 'Gabung stack E1: IAM → katalog → shift → order + perbaikan review', owner: 'Backend', plan: ['2026-12-04', '2026-12-05'], actual: ['2026-12-04', '2026-12-04'], status: 'done', progress: 100, note: 'APPROVED supervisor; PR #4 MERGED ke chore (28c3aa0). Semua backend E1 ada di chore' },
            { name: 'Perbaiki CI: depcruise contracts + gitleaks', owner: 'DevOps', plan: ['2026-12-04', '2026-12-04'], actual: ['2026-12-04', '2026-12-04'], status: 'done', progress: 100, note: 'APPROVED supervisor; PR #2 di-merge ke chore (c47c58b). Kode pertama yang masuk chore' },
            { name: 'Seleksi fitur per interface (POS, KDS, backoffice, QR, CLI)', owner: 'BA + PM + Supervisor', plan: ['2026-12-04', '2026-12-05'], actual: ['2026-12-04', '2026-12-04'], status: 'done', progress: 100, note: 'PR #6 MERGED (8863188): FEATURES.md, BACKLOG baru (51 story), ROADMAP, ARCH v1.3, ADR-002 Adendum 2' },
            { name: 'PLATFORM-003 idempotensi', owner: 'Backend', plan: ['2026-12-04', '2026-12-04'], actual: ['2026-12-03', '2026-12-04'], status: 'done', progress: 100, stories: ['PLATFORM-003'], note: 'APPROVED inti (819b2b5); probe supervisor: lintas tenant & COMMIT gagal aman. Done setelah adapter Nest + 4 minor di PR 0 CORE_IAM-001 Merged ke chore lewat PR #4 (4 Des)' },
            { name: 'Bootstrap API Nest + Fastify (PR 0 CORE_IAM-001)', owner: 'Backend', plan: ['2026-12-04', '2026-12-04'], actual: ['2026-12-04', '2026-12-04'], status: 'done', progress: 100, stories: ['CORE_IAM-001'], note: 'APPROVED (pengecualian ukuran fondasi). Smoke: /health 200, JWT alg:none ditolak' },
            { name: 'CORE_IAM-001 login PIN + token perangkat', owner: 'Backend + Frontend', plan: ['2026-12-04', '2026-12-05'], actual: ['2026-12-04', '2026-12-04'], status: 'done', progress: 100, stories: ['CORE_IAM-001'], note: 'APPROVED supervisor dengan syarat: test asumsi keamanan (user nonaktif, perangkat pending), token perangkat dicetak seed, AUTH_JWT_KEYS di .env.example, dok kontrak. Lanjutan sebelum pilot: batas gagal PIN beruntun (NIST) + buka kunci manager Merged ke chore lewat PR #4 (4 Des)' },
            { name: 'CORE_CATALOG-001 katalog + RupiahCodec', owner: 'Backend', plan: ['2026-12-05', '2026-12-05'], actual: ['2026-12-04', '2026-12-04'], status: 'done', progress: 100, stories: ['CORE_CATALOG-001'], note: 'APPROVED supervisor (90/90 dijalankan ulang sendiri). Tinggal digabung ke int/E1-platform' },
            { name: 'CORE_SHIFT-001 buka shift', owner: 'Backend + Frontend', plan: ['2026-12-05', '2026-12-05'], actual: ['2026-12-04', '2026-12-04'], status: 'done', progress: 100, stories: ['CORE_SHIFT-001'], note: 'BE + FE merged (PR #4, #5); test balapan ditambah; E2E lulus' },
            { name: 'CORE_POS-002 order + bayar tunai', owner: 'Backend', plan: ['2026-12-05', '2026-12-06'], actual: ['2026-12-04', '2026-12-04'], status: 'done', progress: 100, stories: ['CORE_POS-002'], note: 'APPROVED supervisor (ebb5bb2): 125 test integrasi, galat PAYMENT_METHOD_INACTIVE 422, total C-1 Rp80.500. Semua backend E1 selesai; tinggal digabung ke int/E1-platform' },
            { name: 'UI staff E1: login PIN, buka shift, layar kasir', owner: 'Frontend', plan: ['2026-12-03', '2026-12-06'], actual: ['2026-12-02', '2026-12-04'], status: 'done', progress: 100, stories: ['CORE_IAM-001 (FE)', 'CORE_SHIFT-001 (FE)', 'CORE_POS-003'], note: 'APPROVED supervisor, PR #5 MERGED (48f7170): API nyata, 4 profil tablet (portrait + landscape), Uang pas + Bayar terlihat tanpa gulir, Playwright 20/20. Sebelum pilot: auto-scroll ke item baru + ringkas rincian pajak di layar pendek' },
            { name: 'Dokumen tertunda E1: ERD aktor POS, CORE_IAM-002 lockout PIN, ADR-001 Amandemen 1, migrasi immutable, runbook kid JWT', owner: 'BA + PM (akun 2)', plan: ['2026-12-04', '2026-12-05'], actual: ['2026-12-04', '2026-12-05'], status: 'done', progress: 100, note: 'PR #7 MERGED (b3f1258) setelah APPROVED supervisor. SIT-00 menyusul di akun kedua' },
            { name: 'Perbaiki balapan buka shift ID sama serentak (ditemukan CI)', owner: 'Backend', plan: ['2026-12-05', '2026-12-05'], actual: ['2026-12-05', '2026-12-05'], status: 'done', progress: 100, stories: ['CORE_SHIFT-001'], note: 'PR #9 MERGED (64c7a35): 1 baris + unit test deterministik; 300/300 lulus. Lanjutan: test kunci GET dibuat stabil + header keamanan + ID_CONFLICT generik' },
            { name: 'Pengerasan E1: header keamanan, ID_UNAVAILABLE generik, test kunci deterministik', owner: 'Backend + Frontend + QA', plan: ['2026-12-05', '2026-12-05'], actual: ['2026-12-05', '2026-12-05'], status: 'done', progress: 100, note: 'PR #10 (cf599a4) + #11 (9042919) MERGED: QA-E1-01/02 ditutup, SIT-00 47/47. Sisa Minor: QA-E1-03 header SSE + HSTS di edge' },
          ],
        },
        {
          id: 'W0.4', name: 'Validasi metode', tasks: [
            { name: 'E2E lokal: PIN → buka shift → order tunai, 2 kafe', owner: 'QA + Pemilik', plan: ['2026-12-06', '2026-12-06'], actual: ['2026-12-04', '2026-12-04'], status: 'done', progress: 100, note: 'LULUS 4 Des (2 hari lebih awal): KOTA & SINAR, Chromium tablet Android + WebKit iPad; C-1 Rp80.500, SINAR Rp89.000; 18/18 uji API/keamanan. 0 Blocker/Major, 2 Minor (header keamanan, info ID_CONFLICT). docs/qa/E2E-E1.md + 9 tangkapan layar. Belum: perangkat nyata' },
            { name: 'SIT-00 + uji keamanan E1', owner: 'QA', plan: ['2026-12-06', '2026-12-07'], actual: ['2026-12-05', '2026-12-05'], status: 'done', progress: 100, note: 'PR #8 MERGED (1477fdb): lulus bersyarat 44/47; 3 gagal = QA-E1-01 header + QA-E1-02 oracle ID_CONFLICT (perbaikan BE berjalan, branch fix/e1-hardening). Rekomendasi CSP' },
            { name: 'E3 sisipkan pelanggaran RLS', owner: 'Supervisor + DevOps + QA', plan: ['2026-12-07', '2026-12-07'], actual: ['2026-12-05', '2026-12-05'], status: 'done', progress: 100, note: 'PR #14: 6/10 mutan tertangkap; 5 celah pagar (QA-E3-01..05) → BE menambah pagar (fix/e3-guards); E3-01 & E3-03 wajib sebelum merge story BE berikutnya. Kode saat ini tidak bocor' },
            { name: 'Pengesahan dependensi FE + skrip test:sit', owner: 'DevOps', plan: ['2026-12-05', '2026-12-05'], actual: ['2026-12-05', '2026-12-05'], status: 'done', progress: 100, note: 'PR #13: 22 entri catalog lolos (lisensi, umur rilis, tanpa skrip install); infra/DEPS.md' },
            { name: 'E2 eksperimen metode', owner: 'Orchestrator', plan: ['2026-12-07', '2026-12-08'], status: 'cut', progress: 0, note: 'DIPANGKAS 9 Des (putusan orchestrator): story pembanding CORE_IAM-003 sudah selesai lewat jalur biasa; metrik metode sudah diukur dari kecepatan nyata (EVAL-SPRINT-00, M1–M8). Mengulang eksperimen memakan kuota tanpa mengubah keputusan' },
            { name: 'Evaluasi Sprint 0 + kalibrasi ulang roadmap dari kecepatan nyata', owner: 'PM + Supervisor', plan: ['2026-12-08', '2026-12-08'], actual: ['2026-12-05', '2026-12-05'], status: 'done', progress: 100, note: 'PR #12 (5e42f18): ±8 story/mg (batas kuota token), 10 story Done mg 1; go-live tentatif 27 Jan–2 Feb dengan pangkas QR (45 story); metode M1–M8 berlaku 8 Des; blok berisiko (offline, cetak, SSE, pairing) dikerjakan mg 2–4' },
          ],
        },
      ],
    },
    {
      id: 'p1', name: 'Fase 1 · MVP + onboarding pilot (53 story, 52 sebelum go-live; pangkas QR → 47/46; ROADMAP §2b, BACKLOG)',
      waves: [
        {
          id: 'W1.1', name: 'Platform lanjutan & provisioning', tasks: [
            { name: 'Platform: audit, relay outbox, worker pg-boss, refresh token, SSE, ModuleGuard (PLATFORM-005..009, 011)', owner: 'Backend + Frontend + DevOps', planW: [2, 3], actual: ['2026-12-06', '2026-12-09'], status: 'done', progress: 100, stories: ['PLATFORM-005','PLATFORM-006','PLATFORM-007','PLATFORM-008','PLATFORM-009','PLATFORM-011'], note: '011 (#20), 006 (#21), 005 (#27/#34/#33/#48), 007 (#30/#31/#39), 008 SSE BE+FE (#35/#36/#32/#41/#52), 009 bag.1 + AC4 (#38/#53). Sisa: uji perangkat nyata (AC5 SSE, AC5 PLATFORM-009) menunggu tunnel → task W1.6. PLATFORM-010 = G1-11 C4; tests/security kini dijalankan di CI job integration #68 (99507e1)' },
            { name: 'CORE_IAM-003 cek status user per request + uji keamanan QA (CORE_IAM-003, PLATFORM-005)', owner: 'Backend + Frontend + QA', planW: [2, 2], actual: ['2026-12-07', '2026-12-08'], status: 'done', progress: 100, stories: ['CORE_IAM-003'], note: 'BE #22, FE #28, QA #37 (50 security + 13 SIT; tests/security belum di CI)' },
            { name: 'PLATFORM-004 provisioning tenant (CLI) — G1-0', owner: 'Backend + DevOps', planW: [1, 1], actual: ['2026-12-03', '2026-12-04'], status: 'done', progress: 100, stories: ['PLATFORM-004'], note: 'Merged lewat PR #4' },
          ],
        },
        {
          id: 'W1.2', name: 'Onboarding: outlet, akses, katalog (G1)', tasks: [
            { name: 'G1-1 Buat outlet (CLI operator, OutletCreated)', owner: 'Backend', planW: [2, 3], actual: ['2026-12-08', '2026-12-08'], status: 'done', progress: 100, stories: ['CORE_IAM-004'], note: 'PR #29 merged' },
            { name: 'G1-4 Setelan default outlet (handler OutletCreated)', owner: 'Backend', planW: [2, 3], actual: ['2026-12-09', '2026-12-10'], status: 'done', progress: 100, stories: ['CORE_POS-004'], note: 'BE merged #55 (62d688f) + FE merged #70 (13926ae): setelan default otomatis saat outlet dibuat; POS menampilkan pesan Outlet belum siap untuk 409 OUTLET_NOT_READY. Tindak lanjut: galat 5xx/jaringan di /shifts/current masih menampilkan form Rp0' },
            { name: 'G1-2a Login backoffice, pilih tenant, kunci akun', owner: 'Backend + Frontend', planW: [3, 3], actual: ['2026-12-08', null], status: 'done', progress: 100, stories: ['CORE_IAM-005'], note: 'BE #46/#49/#50 (migrasi 0024/0025, /auth/login + select-tenant, AuthGuard kind + /bo/me) dan FE #60 (klien sesi + MSW, 5b85009) / #61 (login + pilih brand + shell, 081f44d) merged 9 Des; uji keamanan QA CORE_IAM-005 menyusul' },
            { name: 'G1-2b Ganti kata sandi wajib + sukarela', owner: 'Backend + Frontend', planW: [3, 3], actual: ['2026-12-10', '2026-12-14'], status: 'done', progress: 100, stories: ['CORE_IAM-006'], note: 'BE #82/#83 + fix #89/#94, uji keamanan #87; FE #97 (d2e6460) + #98 (a1ee85b) merged 14 Des' },
            { name: 'G1-6 Staf + 5 peran bawaan BR-01-6 + PIN', owner: 'Backend + Frontend', planW: [3, 4], actual: ['2026-12-14', '2026-12-15'], status: 'done', progress: 100, stories: ['CORE_IAM-007'], note: 'U2: editor peran ditunda; izin lewat CLI operator. BE #92/#93, FE #100/#101 (90211db), uji keamanan #103 LULUS setelah fix #104 — selesai 15 Des' },
            { name: 'G1-5a Izin per outlet untuk backoffice (prasyarat G1-5)', owner: 'Backend + Frontend', planW: [4, 4], actual: ['2026-12-10', '2026-12-10'], status: 'done', progress: 100, stories: ['CORE_IAM-010'], note: 'CORE_IAM-010 merged #64 (88dff30): guard @RequiresPermission + @PermissionScope lewat PermissionPort/OutletResolverPort, pemindai rute, unit 183 + integrasi 393. Sisa kecil: tampilan izin FE (AC6), /bo/me tenantPermissions, uji QA manipulasi outletId merged #76 (730860f)' },
            { name: 'G1-5 Form setelan pajak (satu form semua field)', owner: 'Backend + Frontend', planW: [4, 4], actual: ['2026-12-10', null], status: 'active', progress: 70, note: 'CORE_POS-005 BE merged #71 (93169ab); FE kerangka halaman setelan outlet #84 (6f05a6a); bagian pajak & contoh nota #85 (4941e9c) merged 12 Des' },
            { name: 'G1-7 Katalog CSV ekspor → edit → impor (upsert per sku)', owner: 'Backend', planW: [4, 4], actual: ['2026-12-14', null], status: 'active', progress: 70, note: 'U1: tanpa hapus, tanpa UI CRUD. Ekspor + kontrak #108 (9aad853); impor modifier #110 (463efca); impor menu #118, halaman FE #114/#115, uji keamanan #117 di review' },
            { name: 'G1-9 Reset kata sandi oleh operator (CLI)', owner: 'Backend', planW: [4, 4], actual: ['2026-12-12', '2026-12-12'], status: 'done', progress: 100, note: 'CORE_IAM-008 merged #90 (7df4744): CLI account:reset-password --tenant-code (ADR-002 Adendum 2)' },
            { name: 'F1-IAM-1 Registry izin + batas gagal PIN + buka kunci manager', owner: 'Backend + Frontend', planW: [3, 4], actual: ['2026-12-08', '2026-12-12'], status: 'done', progress: 100, stories: ['CORE_IAM-002'], note: 'Registry izin (#45), roles:sync + audit (#47), batas gagal PIN + throttle (#58), buka kunci + status PIN (#59); tindak lanjut lengkap: hierarki buka kunci #63 (2da1630), aturan story/ERD #86 (1586e32), uji keamanan PIN #73 (f6ac83a), FE AC6 tampilan PIN #88 (fdf71e1, 12 Des). Syarat pilot (NIST 800-63B)' },
            { name: 'G1-11 Izin & batas diskon per peran (CLI) + aktif/nonaktif modul per outlet', owner: 'Backend', planW: [4, 4], actual: ['2026-12-09', null], status: 'active', progress: 60, stories: ['PLATFORM-010'], note: 'PLATFORM-010 merged #57 (c622f34): CLI module:enable|disable|list, audit + event OutletModuleEnabled/Disabled@1. Sisa: izin & batas diskon per peran (F5); runbook CLI operator module:* & roles:sync merged #67 (60a6b0a)' },
            { name: 'G1-5b Setelan shift, metode bayar, profil & struk', owner: 'Backend + Frontend', planW: [5, 5], actual: ['2026-12-10', null], status: 'active', progress: 85, note: 'BE merged: setelan shift & kas outlet #72 (732421a, CORE_SHIFT-002), profil outlet & teks struk + jam tutup hari berlaku besok #74 (de859af, CORE_IAM-009). metode bayar BE #91 (2010bec, CORE_POS-006) + fix label #96 (8a5e433) + uji keamanan LULUS #95 (c12b84f), 14 Des. FE metode bayar #99 (62f2cd3). Sisa: FE shift/profil' },
          ],
        },
        {
          id: 'W1.3', name: 'Perangkat & cetak', tasks: [
            { name: 'G1-3 Pairing perangkat (+ AC setup→active lewat CoreIam.recordPosDevicePaired)', owner: 'Backend + Frontend', planW: [3, 4], status: 'todo', progress: 0, note: 'U3; domain wajib sebelum story ini' },
            { name: 'G1-10 Cetak struk saja (PrinterAdapter + print_job)', owner: 'Frontend + Backend', planW: [4, 4], status: 'todo', progress: 0, note: 'U5; 2 story; CoreDevice.enqueuePrint + setelan auto_print (iPad: cetak hanya dari ketukan, uji iPad nyata); uji BT/USB-OTG/AirPrint' },
          ],
        },
        {
          id: 'W1.4', name: 'Transaksi', tasks: [
            { name: 'CORE_CATALOG modifier (+opsi default), stok habis', owner: 'Sahabat (spec + prototipe) → BA, Backend + Frontend', planW: [5, 6], actual: ['2026-12-08', null], status: 'active', progress: 50, note: 'Story CORE_CATALOG-003/004 Ready #62. BE: migrasi modifier + price_snapshot + CatalogChanged@1 #75 (e6d0fec); kontrak + checkGroupRules + modifierGroupsFor #77 (f2b4a30); ModifierWriter + kunci catalog.write + audit #78 (d2346d3) — BE 3/3 selesai. FE menyusul' },
            { name: 'CORE_POS modifier, diskon, open bill, QRIS statis/EDC, void/refund + CASL outlet', owner: 'Backend + Frontend', planW: [5, 7], actual: ['2026-12-15', null], status: 'active', progress: 20, note: '8 story. Story 007/008 merged #109; 009-012 #111 review; BE 007 merged #116 (resolveModifiers) + #120 (order modifier, PRICE_CHANGED); FE sheet #119 + QA 007 berjalan' },
            { name: 'CORE_SHIFT kas masuk/keluar, tutup shift + ShiftTenderPort', owner: 'Backend + Frontend', planW: [6, 7], status: 'todo', progress: 0, note: '3 story' },
          ],
        },
        {
          id: 'W1.5', name: 'Offline, laporan, dapur', tasks: [
            { name: 'POS offline (snapshot Dexie, antrean + sinkron, shift/PIN offline, cetak lokal)', owner: 'Frontend + Backend', planW: [3, 5], status: 'todo', progress: 0, note: 'ADR-003 offline + ADR-004 cetak DITERIMA (PR #16, 6 Des). DoR: amandemen CORE_POS-002/CORE_IAM-001/ERD oleh BA (review supervisor) sebelum spec F1-OFF/G1-10' },
            { name: 'CORE_REPORT rekap harian', owner: 'Backend + Frontend', planW: [7, 7], status: 'todo', progress: 0, note: '2 story; pangkas ke-3; ekspor CSV (F1-REP-3) dikerjakan saat pilot mg 12–13' },
            { name: 'MOD_KDS layar/tiket', owner: 'Backend + Frontend', planW: [7, 8], status: 'todo', progress: 0, note: '3 story; pangkas ke-2. Bila dipangkas penuh: kafe pilot harus bisa jalan tanpa tiket' },
          ],
        },
        {
          id: 'W1.6', name: 'QR & kesiapan pilot', tasks: [
            { name: 'MOD_TABLE_QR self-order', owner: 'Backend + Frontend', planW: [10, 11], status: 'cut', progress: 0, note: 'Pangkas ke-1 (±6 story)' },
            { name: 'Uji perangkat nyata Android + iPad', owner: 'QA + Pemilik', planW: [2, 8], status: 'waiting', progress: 0, note: 'Menunggu tunnel (langkah pemilik, runbook #42): AC5 SSE PLATFORM-008, AC5 PLATFORM-009, E1' },
            { name: 'SIT + regresi final, latihan restore backup', owner: 'QA + DevOps', planW: [8, 9], status: 'todo', progress: 0 },
          ],
        },
      ],
    },
    {
      id: 'p2', name: 'Fase 2 · Pilot & klien berbayar',
      waves: [
        { id: 'W2.1', name: 'Pilot 1 outlet', tasks: [
          { name: 'Pilot 1 outlet (≥ 4 minggu)', owner: 'Semua', planW: [9, 13], status: 'waiting', progress: 0, note: 'Realistis mg 11–14 (Ramadan); ≤ mg 10 hanya bila QR + KDS dipangkas penuh; alternatif setelah Lebaran ±mg 16. Menunggu pemilik' },
        ] },
        { id: 'W2.2', name: 'Siap klien berbayar', tasks: [
          { name: 'Midtrans BYO-keys', owner: 'Backend', planW: [11, 13], status: 'todo', progress: 0 },
          { name: 'Pindah ke VPS lokal', owner: 'DevOps', planW: [13, 15], status: 'todo', progress: 0 },
        ] },
      ],
    },
    {
      id: 'p3', name: 'Fase 3 · Modul opsional (rencana kasar)',
      waves: [
        { id: 'W3.1', name: 'Stok & pelanggan', tasks: [
          { name: 'MOD_INVENTORY', owner: 'Tim', planW: [19, 22], status: 'todo', progress: 0 },
          { name: 'MOD_CRM', owner: 'Tim', planW: [23, 25], status: 'todo', progress: 0 },
        ] },
        { id: 'W3.2', name: 'Pembelian & akuntansi', tasks: [
          { name: 'MOD_PROCUREMENT', owner: 'Tim', planW: [26, 28], status: 'todo', progress: 0 },
          { name: 'MOD_ACCOUNTING', owner: 'Tim', planW: [29, 33], status: 'todo', progress: 0 },
        ] },
        { id: 'W3.3', name: 'Kanal online', tasks: [
          { name: 'MOD_DELIVERY', owner: 'Tim', planW: [34, 37], status: 'todo', progress: 0 },
        ] },
      ],
    },
  ],
};
