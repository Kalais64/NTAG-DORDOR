# Evaluasi Sprint 0 + kalibrasi roadmap
_2026-12-05 · project-manager · gerbang metode 8 Des (W0.4) · pemilik mendelegasikan keputusan · sumber: LOG §2–4, Gantt `data.js`,
METODE, ROADMAP §2b, BACKLOG, SIT-00, E2E-E1, `gh pr list` (#2–#11), data kuota dari orchestrator. Minggu ke-1 = 1 Des 2026._

## 1. Metrik METODE (minggu 1: 1–5 Des)
| Metrik | Nilai | Ambang | Status |
|---|---|---|---|
| Throughput | **10 story Done** (9 E1 + PLATFORM-004 = G1-0 Fase 1) + 2 story Ready (CORE_IAM-002/003) dalam ±4,5 hari; rencana 9 → 111% | ≥70% | hijau |
| Rasio realisasi/estimasi | Kode E1 rencana 2–6 Des → selesai 4 Des (**0,6**); termasuk pengerasan + SIT (rencana s.d. 7 Des) → 5 Des (**0,8**). E2E lokal 2 hari lebih awal | — | hijau |
| First-pass | Spec 0/9 (2,3 siklus); kode ±7/10 APPROVED (dengan syarat) di review pertama, ±2/10 tanpa syarat; PLATFORM-004 & CORE_POS-002 CHANGES REQUESTED | ≥60% | spec merah, kode hijau |
| Siklus review | Spec 2,3 · kode ±1,3 | ≤1,5 | kuning → hijau |
| Bug lolos CI + supervisor | 2 Minor (QA-E1-01 header, QA-E1-02 oracle keberadaan ID lintas tenant; ditutup PR #10). **0 bocor data tenant** | ≤1, 0 bocor | kuning |
| Temuan supervisor (tertangkap sebelum merge) | Story: 2 Blocker, 3 Major, 6 Minor. Kode: balapan buka shift (test balapan → CI, PR #9), tata letak kasir, `PAYMENT_METHOD_INACTIVE`, advisory lock PLATFORM-004 | — | rantai koreksi efektif |
| AC berubah setelah implementasi | 1/9 (CORE_SHIFT-001 `ID_UNAVAILABLE`) = 11% | ≤20% | hijau |
| Waktu review pemilik | Tidak diukur; pemilik mendelegasikan (BP/ERD disetujui 1 hari, "UI ok") | ≤30 mnt | data kurang |
| Ukuran PR | 3 pengecualian fondasi (PLATFORM-004 851, CORE_IAM-001 PR 0, integrasi). PR #4: 8 story, 5.855 baris non-test (±730/story) | ±400/PR/peran | deviasi |
| Kontradiksi CLAUDE/KEP/agen | 0 terbuka | 0 | hijau |
| Kuota token | Akun utama ±65%, akun Pro kedua ±60% dari kuota mingguan dalam ±4,5 hari; Pro kedua habis ±15–25 mnt bila subagen paralel | — | **batas utama** |
| Gangguan | Jaringan putus ±3,5 jam, subagen headless macet ±3 jam (diperbaiki), Mac tidur saat baterai | — | ±6,5 jam hilang |

Gerbang metode: E1 DoD ✔ (kecuali uji perangkat nyata, pindah ke W1.6/G1-10), SIT-00 47/47 ✔, E3 belum → **hijau bersyarat**: skala ke
Fase 1 setelah E3 tertangkap (paling lambat 8 Des). E2 dijalankan pada story yang memang harus dibangun (CORE_IAM-003 lewat jalur
ringkas orchestrator + supervisor vs CORE_IAM-002 tim lengkap), tanpa story buangan.

## 2. Berhasil / tidak
| Berhasil | Tidak / perlu diubah |
|---|---|
| BP + ERD + spec E1 di depan → kode cepat, AC jarang berubah | Spec first-pass 0/9: story terlalu besar, rumus belum eksak |
| Contract-first + MSW: FE paralel, sambung ke API nyata tanpa rework besar | Branch bertumpuk → PR integrasi raksasa (#3/#4), sulit direview |
| Supervisor + QA menangkap bug nyata; CI menangkap balapan | Akun Pro kedua habis cepat bila subagen paralel |
| Autopilot malam dua akun; E2E 2 hari lebih awal | Log run tanpa token/durasi (banyak "—"); BACKLOG G1-0 basi |
| Pagar RLS: 0 bocor data tenant di E2E + SIT | Perangkat nyata belum diuji; E3/E2 belum jalan |

## 3. Perubahan metode M1–M8 (berlaku 8 Des: putusan orchestrator dengan ubahan supervisor; aturan: `METODE.md` §Aturan pasca-S0)
| # | Inti | Alasan (temuan S0) |
|---|---|---|
| M1 | Akun Pro kedua: 1 subagen berurutan | Kuota sesi Pro habis 15–25 mnt saat paralel |
| M2 | Merge per story; kontrak → BE → FE; CI chore hijau tiap merge; tumpukan maks 2 | PR #4: 8 story, 5.855 baris non-test |
| M3 | Anggaran token per story = sinyal, bukan pemotong test/review | Kuota = batas kapasitas |
| M4 | ±400 baris non-test tanpa pengecualian | 3 pengecualian fondasi sudah cukup |
| M5 | Batch spec boleh, putusan per story; offline & cetak wajib ADR sebelum spec | Spec first-pass 0/9 |
| M6 | Log run mencatat token per story | Metrik token tidak terukur |
| M7 | Ketahanan operasional (devops + orchestrator) | ±6,5 jam hilang |
| M8 | Uji perangkat nyata mulai 8 Des lewat Quick Tunnel; domain sebelum SSE/pairing | E1 hanya emulasi Chromium/WebKit |

## 4. Kalibrasi kapasitas (batas = kuota token mingguan, bukan jam kerja)
| Langkah | Nilai |
|---|---|
| Teramati | 10 story Done memakai 125 dari 200 pp gabungan 2 akun |
| Setara 100% kuota | 10 × 200/125 = **±16 story/mg**; beban non-story (BP/ERD, ROADMAP/ADR, SIT, log) dianggap tetap ikut terulang (konservatif) · × 0,85 cadangan (gangguan, hotfix) = 13,6 |
| Koreksi Fase 1 | ÷1,3 pasangan BE+FE · ÷1,25 spec just-in-time + area baru (SSE, offline, cetak) → **±8 story/mg** |
| Rentang perencanaan | pesimis 6 · **dasar 8** · optimis 10 (= laju teramati) |
| Syarat | ÷1,25 optimis untuk ±10 story berisiko (offline ×5, cetak ×2, SSE, pairing) → blok berisiko **wajib dikerjakan lebih awal** (mg 2–4), bukan di ujung |

## 5. Proyeksi go-live (Fase 1 mulai efektif mg 2,5 setelah E3; tanpa hari libur; +1 mg kesiapan: perangkat nyata, SIT final, restore)
Sisa: **51** (52 sebelum go-live termasuk PLATFORM-004 Done) atau **45** (46 sebelum go-live termasuk PLATFORM-004, pangkas QR). Ramadan ±8 Feb–9/10 Mar 2027 (BRIN/Kemenag, Muhammadiyah).

| Skenario | 6/mg | **8/mg** | 10/mg |
|---|---|---|---|
| 51 sisa (52) | mg 12 (±16–23 Feb, Ramadan) | mg 9–10 (±1–8 Feb, mepet Ramadan) | mg 8–9 (23–30 Jan) |
| 45 sisa (46, pangkas QR) | mg 11 (±9–16 Feb, Ramadan) | **mg 9 (27 Jan–2 Feb)** | mg 8 (19–26 Jan) |
| 43 sisa (44, QR + KDS tiket saja) | mg 10–11 (±7–14 Feb, awal Ramadan) | mg 8–9 (25 Jan–1 Feb) | mg 7–8 (18–25 Jan) |
_Rumus: kesiapan selesai = 1,5 + sisa/kapasitas + 1 minggu sejak 1 Des; go-live ≤1 minggu sesudahnya._

## 6. Rekomendasi
- **Go-live tentatif: jendela 27 Jan–2 Feb 2027 (mg 9)**, skenario pangkas QR (45 sisa, 46 sebelum go-live termasuk PLATFORM-004), ≥6 hari sebelum Ramadan.
  Klien berbayar pertama ±1 Mar 2027 (setelah ≥4 mg pilot).
- **Gerbang scope 28 Des** — sah hanya bila mg 2–4 memuat ≥1 story offline/SSE/cetak Done; bila tidak, laju dihitung pesimis (6/mg). Laju nyata mg 2–4: ≥9,5/mg → QR tetap, go-live sama · 6–9,5 → **pangkas QR** (default) · 5–6 → pangkas
  QR + KDS tiket saja (go-live ±mg 10, awal Ramadan, hanya bila kafe pilot bersedia) · <5 atau kafe menolak → setelah Lebaran
  (Selasa 16 Mar 2027, mg 16). Rekap harian (pangkas ke-3) hanya bila <5 dan go-live tetap ingin sebelum Ramadan. QR dikerjakan terakhir agar pangkas tanpa biaya.
- Fase 1 dimulai 8 Des (bukan mg 3): urutan BACKLOG §D dengan blok berisiko lebih awal (ADR offline + cetak dulu, M5); CORE_IAM-002/003 sudah Ready.
- Pemilik (tindakan, bukan pertanyaan): beli domain Rp9.900 sebelum story SSE/pairing/KDS pertama (±15 Des); Quick Tunnel tidak mendukung SSE.

Sumber Ramadan 1448 H: [Metro TV (BRIN)](https://www.metrotvnews.com/read/KYVC0XgP-prediksi-awal-ramadan-dan-lebaran-2027-versi-brin),
[Disway (Muhammadiyah)](https://disway.id/read/969412/disway.id), [Bloomberg Technoz (kalender Kemenag)](https://www.bloombergtechnoz.com/detail-news/126848/cek-tanggal-puasa-ramadan-2027-lebaran-dan-jadwal-libur-resmi/2).
