// Data Gantt Seduhin — satu-satunya file yang diubah saat update progres (orchestrator/PM, setiap push).
// Struktur: fase → wave (= sprint di dalam fase) → task.
//   plan:   target  [mulai, selesai]  (ISO) atau planW: [mgAwal, mgAkhir] (minggu ke-1 = 1 Des 2026)
//   actual: realisasi [mulai, selesai] ; selesai = null bila masih berjalan ; kosong bila belum mulai
//   status: done | active | review | todo | waiting (menunggu pemilik/hambatan) | cut (kandidat pangkas)
window.SEDUHIN_GANTT = {
  updated: '2026-12-02',
  start: '2026-12-01',
  weeks: 40,

  bands: [
    { label: 'Natal & Tahun Baru', from: '2026-12-24', to: '2027-01-01' },
    { label: 'Ramadan (perkiraan)', from: '2027-02-08', to: '2027-03-09' },
    { label: 'Idulfitri', from: '2027-03-09', to: '2027-03-12' },
  ],

  milestones: [
    { label: 'Gerbang metode', date: '2026-12-14', status: 'todo' },
    { label: 'Gerbang scope', date: '2026-12-28', status: 'todo' },
    { label: 'Go-live pilot (tentatif)', date: '2027-02-02', status: 'waiting' },
    { label: 'Klien berbayar pertama', date: '2027-03-16', status: 'todo' },
  ],

  decisions: [
    { q: 'UI prototipe responsif: setuju di-merge? (balas "UI oke")', since: '2026-12-02' },
    { q: 'Database lokal untuk test: Docker Desktop / Colima / Postgres Homebrew', since: '2026-12-02' },
    { q: 'Go-live pilot: ≤ 25 Jan 2027 atau setelah Lebaran', since: '2026-12-02' },
    { q: 'Kapan beli domain seduhin.biz.id (Rp9.900)', since: '2026-12-02' },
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
            { name: 'ROADMAP, ADR-001, ADR-002', owner: 'PM + Supervisor', plan: ['2026-12-02', '2026-12-03'], actual: ['2026-12-02', null], status: 'review', progress: 80, note: 'Adendum ADR-002 perlu ralat (advisory lock, SET ROLE); keputusan pangkas U1–U5 diubah supervisor' },
            { name: 'Perbaikan UI responsif prototipe', owner: 'Frontend + QA', plan: ['2026-12-02', '2026-12-03'], actual: ['2026-12-02', '2026-12-02'], status: 'review', progress: 90, note: 'Major 130 → 0; menunggu "UI oke" pemilik. Branch fix/ui-responsive-prototype' },
          ],
        },
        {
          id: 'W0.3', name: 'E1 — fitur tipis', tasks: [
            { name: 'CORE_POS-001 pajak & service charge', owner: 'Backend', plan: ['2026-12-03', '2026-12-04'], actual: ['2026-12-02', '2026-12-02'], status: 'review', progress: 90, stories: ['CORE_POS-001'], note: 'Merged (0df19ed). Done setelah uji keamanan QA' },
            { name: 'PLATFORM-001 tenancy + RLS', owner: 'Backend', plan: ['2026-12-03', '2026-12-04'], status: 'waiting', progress: 0, stories: ['PLATFORM-001'], note: 'Butuh PostgreSQL lokal (keputusan Docker)' },
            { name: 'PLATFORM-002 schema catalog/pos/shift', owner: 'Backend', plan: ['2026-12-04', '2026-12-05'], status: 'todo', progress: 0, stories: ['PLATFORM-002'] },
            { name: 'PLATFORM-003 idempotensi', owner: 'Backend', plan: ['2026-12-04', '2026-12-05'], status: 'todo', progress: 0, stories: ['PLATFORM-003'] },
            { name: 'CORE_IAM-001 login PIN + token perangkat', owner: 'Backend + Frontend', plan: ['2026-12-05', '2026-12-07'], status: 'todo', progress: 0, stories: ['CORE_IAM-001'] },
            { name: 'CORE_CATALOG-001 katalog + RupiahCodec', owner: 'Backend', plan: ['2026-12-07', '2026-12-08'], status: 'todo', progress: 0, stories: ['CORE_CATALOG-001'] },
            { name: 'CORE_SHIFT-001 buka shift', owner: 'Backend + Frontend', plan: ['2026-12-08', '2026-12-09'], status: 'todo', progress: 0, stories: ['CORE_SHIFT-001'] },
            { name: 'CORE_POS-002 order + bayar tunai', owner: 'Backend', plan: ['2026-12-09', '2026-12-10'], status: 'todo', progress: 0, stories: ['CORE_POS-002'] },
            { name: 'CORE_POS-003 layar kasir Android/iPad', owner: 'Frontend', plan: ['2026-12-08', '2026-12-11'], status: 'todo', progress: 0, stories: ['CORE_POS-003'] },
          ],
        },
        {
          id: 'W0.4', name: 'Validasi metode', tasks: [
            { name: 'E2 eksperimen metode', owner: 'Orchestrator', plan: ['2026-12-09', '2026-12-10'], status: 'todo', progress: 0 },
            { name: 'E3 sisipkan pelanggaran RLS', owner: 'Supervisor + DevOps + QA', plan: ['2026-12-10', '2026-12-11'], status: 'todo', progress: 0 },
            { name: 'SIT-00 + uji keamanan E1', owner: 'QA', plan: ['2026-12-11', '2026-12-12'], status: 'todo', progress: 0 },
            { name: 'Evaluasi Sprint 0', owner: 'PM + Pemilik', plan: ['2026-12-14', '2026-12-14'], status: 'todo', progress: 0 },
          ],
        },
      ],
    },
    {
      id: 'p1', name: 'Fase 1 · MVP + onboarding pilot',
      waves: [
        {
          id: 'W1.1', name: 'Platform lanjutan & provisioning', tasks: [
            { name: 'Platform: refresh token, outbox relay seq, SSE, ModuleGuard, audit', owner: 'Backend + DevOps', planW: [3, 4], status: 'todo', progress: 0 },
            { name: 'PLATFORM-004 provisioning tenant (CLI)', owner: 'Backend + DevOps', planW: [3, 3], status: 'review', progress: 30, stories: ['PLATFORM-004'], note: 'CHANGES REQUESTED r2: port TenantDefaultsPort, advisory lock rate-limit, ON CONFLICT' },
          ],
        },
        {
          id: 'W1.2', name: 'Perangkat, katalog, outlet', tasks: [
            { name: 'CORE_DEVICE pairing + cetak online/offline', owner: 'Backend + Frontend', planW: [4, 5], status: 'todo', progress: 0, note: 'Domain wajib sebelum story ini' },
            { name: 'CORE_CATALOG modifier, harga outlet, stok habis', owner: 'Backend + Frontend', planW: [4, 5], status: 'todo', progress: 0 },
            { name: 'Buat outlet + setelan default (OutletCreated)', owner: 'Backend', planW: [4, 4], status: 'todo', progress: 0 },
            { name: 'Login backoffice + ganti kata sandi wajib', owner: 'Backend + Frontend', planW: [4, 5], status: 'todo', progress: 0 },
          ],
        },
        {
          id: 'W1.3', name: 'Transaksi & staf', tasks: [
            { name: 'CORE_POS diskon, open bill, QRIS statis/EDC, void/refund', owner: 'Backend + Frontend', planW: [5, 7], status: 'todo', progress: 0 },
            { name: 'Form setelan pajak outlet (semua field)', owner: 'Backend + Frontend', planW: [5, 5], status: 'todo', progress: 0, note: 'U4 versi supervisor' },
            { name: 'Staf, 5 peran bawaan, PIN', owner: 'Backend + Frontend', planW: [5, 6], status: 'todo', progress: 0, note: 'U2 versi supervisor; editor peran ditunda' },
            { name: 'Cetak struk minimum (PrinterAdapter)', owner: 'Frontend', planW: [5, 6], status: 'todo', progress: 0 },
          ],
        },
        {
          id: 'W1.4', name: 'Shift, offline, katalog CSV', tasks: [
            { name: 'CORE_SHIFT tutup shift + ShiftTenderPort', owner: 'Backend + Frontend', planW: [6, 6], status: 'todo', progress: 0 },
            { name: 'POS offline (Dexie, antrean, sinkron)', owner: 'Frontend + Backend', planW: [6, 8], status: 'todo', progress: 0 },
            { name: 'Katalog impor/ekspor CSV (kunci sku)', owner: 'Backend', planW: [6, 6], status: 'todo', progress: 0, note: 'U1 versi supervisor: upsert per sku, tanpa hapus' },
            { name: 'Reset kata sandi oleh operator (CLI)', owner: 'Backend', planW: [6, 6], status: 'todo', progress: 0 },
          ],
        },
        {
          id: 'W1.5', name: 'Laporan & dapur', tasks: [
            { name: 'CORE_REPORT rekap harian', owner: 'Backend + Frontend', planW: [7, 8], status: 'todo', progress: 0 },
            { name: 'MOD_KDS layar/tiket', owner: 'Backend + Frontend', planW: [7, 8], status: 'todo', progress: 0, note: 'Pangkas ke-2 bila perlu: tiket cetak saja' },
          ],
        },
        {
          id: 'W1.6', name: 'QR & kesiapan pilot', tasks: [
            { name: 'MOD_TABLE_QR self-order', owner: 'Backend + Frontend', planW: [8, 9], status: 'cut', progress: 0, note: 'Pangkas ke-1 untuk menjaga go-live mg 10' },
            { name: 'Uji perangkat nyata Android + iPad', owner: 'QA + Pemilik', planW: [8, 9], status: 'todo', progress: 0 },
            { name: 'SIT + regresi final, latihan restore backup', owner: 'QA + DevOps', planW: [9, 9], status: 'todo', progress: 0 },
          ],
        },
      ],
    },
    {
      id: 'p2', name: 'Fase 2 · Pilot & klien berbayar',
      waves: [
        { id: 'W2.1', name: 'Pilot 1 outlet', tasks: [
          { name: 'Pilot 1 outlet (≥ 4 minggu)', owner: 'Semua', planW: [10, 13], status: 'waiting', progress: 0, note: 'Tanggal menunggu keputusan pemilik (≤ 25 Jan atau setelah Lebaran)' },
        ] },
        { id: 'W2.2', name: 'Siap klien berbayar', tasks: [
          { name: 'Midtrans BYO-keys', owner: 'Backend', planW: [12, 14], status: 'todo', progress: 0 },
          { name: 'Pindah ke VPS lokal', owner: 'DevOps', planW: [14, 16], status: 'todo', progress: 0 },
        ] },
      ],
    },
    {
      id: 'p3', name: 'Fase 3 · Modul opsional (rencana kasar)',
      waves: [
        { id: 'W3.1', name: 'Stok & pelanggan', tasks: [
          { name: 'MOD_INVENTORY', owner: 'Tim', planW: [17, 20], status: 'todo', progress: 0 },
          { name: 'MOD_CRM', owner: 'Tim', planW: [21, 23], status: 'todo', progress: 0 },
        ] },
        { id: 'W3.2', name: 'Pembelian & akuntansi', tasks: [
          { name: 'MOD_PROCUREMENT', owner: 'Tim', planW: [24, 26], status: 'todo', progress: 0 },
          { name: 'MOD_ACCOUNTING', owner: 'Tim', planW: [27, 31], status: 'todo', progress: 0 },
        ] },
        { id: 'W3.3', name: 'Kanal online', tasks: [
          { name: 'MOD_DELIVERY', owner: 'Tim', planW: [32, 35], status: 'todo', progress: 0 },
        ] },
      ],
    },
  ],
};
