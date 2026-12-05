# Metode Kerja — AI-Driven Development
_Disetujui pemilik 2026-12-01. Dasar: riset PM & supervisor (spec-driven development, Claude Code best practices,
DORA 2025, METR 2025). Perubahan metode hanya lewat evaluasi sprint dan persetujuan pemilik._

## Prinsip
1. **Pahami dulu, bangun kemudian.** Semua proses bisnis BP-01..BP-09 dan ERD konseptual semua modul jelas dulu;
   detail (atribut, aturan, story) ditulis *just-in-time* satu sprint sebelum dibangun.
2. **Spec → kontrak → test → implementasi → verifikasi.** Story = spec, kontrak Zod = plan, test per acceptance
   criteria ditulis sebelum kode.
3. **Pagar mesin di atas aturan tertulis.** Aturan mutlak ditegakkan CI + hook (`.claude/settings.json`), bukan prompt.
4. **Batch kecil.** Story ≤1 hari kerja agen, satu modul; diff ≤±400 baris non-test **per PR per peran**
   (BE dan FE story yang sama = PR terpisah). Story fondasi schema boleh lintas modul, dicatat di log run.
5. **Agen berpikir dan meriset sendiri** (aturan di `CLAUDE.md`); pemilik hanya memutuskan uang, akun, selera, risiko.
6. **Ukur, jangan merasa.** Setiap story dicatat di log run; "on the right way" dijawab dengan metrik.

## Ritme (sprint 1 minggu)
| Kapan | Apa | Durasi |
|---|---|---|
| Senin | Planning: hanya story yang lolos Definition of Ready | 30 mnt |
| Harian | Siklus story: explore → plan/kontrak → test → implement → verify (sesi baru per story) | — |
| Harian | **Review pemilik** (kapasitas: ±1 jam/hari ≈ 2 story) | ±1 jam |
| Jumat | Evaluasi: metrik + 6 pertanyaan di bawah | 45 mnt |

| Definition of Ready | Definition of Done |
|---|---|
| Proses (BP) terkait sudah disetujui | CI hijau: lint, typecheck, test, build, dependency-cruiser |
| ≤5 AC Given/When/Then, tiap AC → nama test | Test per AC + test isolasi tenant bila menyentuh data |
| Sketsa kontrak Zod + dampak data (tabel, level tenant/outlet) | Supervisor APPROVED dengan output perintah yang dijalankan ulang sendiri |
| Area file per peran tanpa tumpang tindih; out-of-scope tertulis | UI: screenshot Chrome Android + Safari iPad disetujui pemilik |
| ≤1 hari agen, ≤5 dokumen konteks | Log run terisi |
| | Story auth/tenant/pembayaran/uang/offline: uji keamanan QA LULUS |
| | Sprint: SIT + regresi QA LULUS (Kamis), tanpa Blocker terbuka |
| | Migrasi DB: jalan sebagai `migrator` (bukan superuser), hanya ekstensi trusted di RDS, tanpa `ALTER SYSTEM`/`CREATE ROLE` |
| | Migrasi yang sudah di `main` atau sudah dijalankan di DB bersama tidak diubah; perubahan lewat migrasi baru (dicek supervisor) |

## Metrik "on the right way" (dicek tiap Jumat)
| Metrik | Hijau | Merah |
|---|---|---|
| Diterima di review pertama (first-pass) | ≥60% (S0), ≥70% (S2+) | <40% dua sprint |
| Siklus review per story | ≤1,5 | >2,5 |
| Bug lolos CI + supervisor | ≤1/sprint, **0 bocor tenant** | 1 bocor tenant |
| Waktu review pemilik per story | ≤30 mnt | >60 mnt |
| AC berubah setelah implementasi mulai | ≤20% story | >40% |
| Throughput vs rencana | ≥70% | <50% dua sprint |
| Kontradiksi CLAUDE.md / KEPUTUSAN / definisi agen | 0 | ≥3 |

_Pengecualian fondasi:_ PR CORE_IAM-001 dan PLATFORM-004 melewati batas ±400 baris (Prinsip 4); dihitung di metrik sebagai deviasi,
bukan pelanggaran, dan tidak menjadi preseden. Ditutup per 8 Des (M4).

**Pertanyaan evaluasi:** (1) Agen membangun yang dimaksud spec? (2) Rework lahir di spec, kontrak, kode, atau test?
(3) Pagar mana yang meloloskan bug → jadikan hook/CI. (4) Handoff mana yang hanya menambah biaya? (5) Instruksi mana
yang diabaikan → pangkas atau jadikan hook. (6) Proyeksi tanggal pilot.

## Aturan pasca-S0 (berlaku 8 Des; evaluasi `EVAL-SPRINT-00.md`, putusan orchestrator dengan ubahan supervisor)
| # | Aturan |
|---|---|
| M1 | Akun Pro kedua menjalankan **1 subagen berurutan** (tidak paralel) |
| M2 | **Merge per story**; urutan kontrak → BE → FE; CI `chore/ai-team-planning` hijau setiap merge; tumpukan branch maks 2 |
| M3 | Anggaran token per story = **sinyal**: bila terlampaui, berhenti di commit hijau terakhir lalu orchestrator memutuskan. Dilarang memangkas test/review demi anggaran |
| M4 | ±400 baris non-test per PR per peran **tanpa pengecualian**; migrasi/snapshot Drizzle, lockfile, fixture hasil generator tidak dihitung |
| M5 | Spec boleh ditulis per batch, putusan supervisor per story; blok offline & cetak wajib ADR sebelum spec |
| M6 | Log run mencatat token per story |
| M7 | Ketahanan operasional autopilot (daya/sleep, batas waktu subagen, lanjut setelah jaringan putus): devops + orchestrator |
| M8 | Uji perangkat nyata mulai 8 Des lewat Cloudflare Quick Tunnel (non-SSE); domain sebelum story SSE/pairing |

## Gerbang & pemicu berhenti
- **Gerbang metode (akhir minggu 2):** hijau → skala ke semua modul Fase 1; kuning → satu sprint belajar lagi (maks 1×);
  merah → tim disederhanakan (orchestrator + supervisor; BA/PM hanya untuk spec).
- **Gerbang scope (akhir minggu 4):** sah hanya bila mg 2–4 memuat ≥1 story offline/SSE/cetak Done (aturan pangkas: ROADMAP §2b). Bila proyeksi pilot > minggu 10, pangkas berurutan: (1) QR self-order setelah pilot,
  (2) KDS cukup tiket cetak, (3) laporan cukup rekap harian.
- **Berhenti seketika:** kebocoran lintas tenant → bekukan fitur, audit semua RLS. Agen mengubah test agar lulus →
  cabut otonomi agen itu. Pemilik menolak 2× di area yang sama → pemilik memberi contoh/mock dulu.
