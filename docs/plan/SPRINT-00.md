# Sprint 0 — Belajar & Memahami Bisnis
_Mulai 2026-12-01 · ±1–2 minggu (kapasitas review pemilik ±1 jam/hari) · metode: `docs/plan/METODE.md`_

**Tujuan:** (1) semua proses bisnis BP-01..BP-09 jelas dan disetujui, (2) ERD konseptual semua modul disetujui,
(3) metode AI-driven terbukti pada satu fitur tipis ujung ke ujung.

| # | Pekerjaan | Pemilik | Paralel dengan | Output |
|---|---|---|---|---|
| 1 | Riset praktik kafe Indonesia + peta 9 proses bisnis (aktor, langkah, aturan `BR-*`, pengecualian, event) | business-analyst | 3 | `docs/processes/BP-01..09` |
| 2 | ERD konseptual semua modul (entitas, relasi, level tenant/outlet, modul pemilik) + matriks BP→entitas | business-analyst | 3 | `docs/data/ERD.md`, `ERD-traceability.md` |
| 3 | Monorepo pnpm + Turborepo, Docker Compose (Postgres 16, role `app` NOBYPASSRLS), CI (lint, typecheck, test, Testcontainers, dependency-cruiser, gitleaks), skrip server rumah + tunnel + backup | devops-engineer | 1, 2 | `infra/`, `.github/`, root config |
| 4 | Review riset & keputusan BA (sumber, konsistensi, celah) | supervisor | — | Laporan review |
| 5 | Persetujuan BP & ERD konseptual | **pemilik** | — | Ya/revisi |
| 6 | **E1 — fitur tipis, 9 story** + data seed bersama (`docs/stories/E1-seed.md`). Urutan: **(a)** PLATFORM-001 ∥ CORE_POS-001 (APPROVED supervisor, siap merge; **Done** baru setelah merge + uji keamanan QA story uang; 2 Minor BE boleh menyusul; `RUPIAH_MAX` di `common/rupiah.ts`, 823c23b) → **(b)** PLATFORM-002 ∥ PLATFORM-003 ∥ CORE_IAM-001 → **(c)** CORE_CATALOG-001 (kontrak + codec `Rupiah`) → **(d)** CORE_SHIFT-001 → **(e)** CORE_POS-002 → **(f)** CORE_POS-003 smoke ke API nyata. FE CORE_POS-003 mulai dengan MSW setelah kontrak CATALOG-001 + POS-002 disepakati. Di luar E1: UI pairing, tutup shift, offline, cetak, void, modifier. Uji perangkat boleh lewat quick tunnel (satu origin, `/api`) | BA → backend ∥ frontend | 7 | Kode + test + demo Android/iPad |
| 7 | **E2** — satu story kecil dikerjakan 2 cara (tim lengkap vs orchestrator + supervisor): bandingkan token, waktu, first-pass | orchestrator | 6 | Catatan di evaluasi |
| 8 | **E3** — sisipkan pelanggaran RLS di branch uji; CI/supervisor/QA harus menangkapnya | supervisor + devops + QA | 6 | Bukti pagar bekerja |
| 8b | **SIT E1 + uji keamanan**: PIN → buka shift → order tunai dengan setelan non-default, 2 tenant; IDOR, brute force PIN, replay idempotensi, token dimodifikasi | qa-security-engineer | 8 | `docs/qa/SIT-00.md` |
| 9 | Evaluasi sprint: metrik + gerbang lanjut/ubah | PM + pemilik | — | `docs/plan/SPRINT-00-evaluasi.md` |

**Urutan:** 1–3 paralel → 4 → 5 → 6 (dimulai segera setelah BP-03/BP-04 disetujui) ∥ 7 → 8 → 8b → 9.
**Selesai bila:** 9 BP + ERD konseptual disetujui pemilik, E1 lolos Definition of Done, E3 terbukti tertangkap, SIT-00 LULUS.
