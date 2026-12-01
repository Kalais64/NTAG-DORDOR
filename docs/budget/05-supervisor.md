# 05 · Uji Efisiensi Supervisor (Tahap 3)
_2026-12-01 · supervisor · menguji 04-pm terhadap 01b (free tier), 02, dan 03. 01-devops dipakai hanya sebagai biaya pemicu klien besar. AI dan biaya hidup founder tidak dihitung (arahan pemilik) · **(P)** = perkiraan_

**Keputusan: CHANGES REQUESTED (revisi ringan).** Aritmetika 04-pm benar: A 12,05 · B 116,73 · C 249,68 · A→B 86,73, semuanya sudah dihitung ulang. Tidak ada hitung ganda, dan tidak ada lagi biaya AI atau infra berbayar yang masuk modal. Tiga hal yang masih kurang: (1) kontinjensi bila free tier gagal, (2) gerbang uji restore sebelum data nyata masuk, (3) kit uji yang dibeli sebelum pemicunya. Setelah 5 revisi di "Catatan untuk PM" diterapkan, angkanya siap disetujui.

## Hasil 8 uji PM
| # | Uji | Temuan | Dampak Rp |
|---|---|---|---|
| 1 | Opsi gratis/sewa yang terlewat | Spike printer cukup memakai HP Android pribadi (Chrome ≥137). Drawer bisa memakai milik outlet. QR akrilik Rp20rb bisa diganti stiker laminasi ±Rp5rb (P). Review hukum bisa lewat klinik hukum/inkubator gratis. Domain tetap dibeli, karena jalur Rp0 (sslip.io) kehilangan Tunnel, WAF, dan email | −2,9 jt kit · −0,7 jt QR · −1,5 jt (bersyarat) |
| 2 | Tahunan < bulanan × bulan terpakai | Hanya domain .com (tidak ada opsi bulanan) dan merek (berlaku 10 th). Tidak ada langganan tahunan. **LULUS** | 0 |
| 3 | Beli sebelum pemicu | 03: tablet, drawer, stand, dan hub dibeli bln 1, padahal pertanyaan 03 #1–3 (perangkat outlet, KDS layar atau tiket) belum dijawab. 04 §3: QR outlet 2–3 dibeli bln 5 tanpa pemicu "perjanjian pilot ditandatangani". Domain dan merek: pemicunya sudah tepat, asalkan PDKI dicek dulu | 2,47 jt dipindah ke pos bersyarat |
| 4 | Hitung ganda antarfile | Tidak ada. AI, AWS, dan SES sudah dipisah dengan benar. Ada yang kurang dihitung: B/C butuh GitHub Team (rulesets dan branch protection di repo private untuk kontraktor), dan biaya ini hilang saat beralih ke 01b. Ada rujukan basi di 04: "rincian menyusul di 01b" dan "SES masuk 01" (01b memakai Resend) | +1,1 jt B · +1,4 jt C |
| 5 | Biaya tersembunyi | Oracle mewajibkan kartu kredit internasional (debit/virtual sering ditolak), dan R2 butuh metode bayar. Bila founder belum punya kartu, ada iuran tahunan Rp0–0,3 jt (P). PAYG Oracle/R2 menagih bila kuota terlewati, jadi perlu budget alert + quota policy. PPN PMSE sudah termasuk di harga domain. Eksposur USD skenario A hanya ±$10, jadi buffer kurs tidak perlu. BPJS/THR tidak berlaku untuk freelance, tetapi dev B yang full-time eksklusif 5 bln berisiko dianggap PKWT (+±9,9 jt (P)). Ongkir sudah dihitung | +0,3 jt (semua skenario) |
| 6 | Verifikasi item terbesar | **Tablet Redmi Pad 2:** harga rilis Rp1.999.000, marketplace Rp1,93–2,36 jt → OK (risiko +0,36 jt). **Tarif SDM:** median full-stack Rp10,4 jt (Indeed, rentang 4,3–24,8 jt); full-stack Rp8–28 jt dan mid Rp6–10 jt (Dealls). Jadi Rp15 jt (B) dan mid FE Rp12,5 jt (C) berada di atas median. **Kuota Oracle A1:** pemotongan menjadi 2 OCPU/12 GB terkonfirmasi (tanggal efektif berbeda antarsumber: 15-6 atau 18-8-2026), sehingga topologi 01b pas di batas kuota | B −18 jt (tarif Rp12 jt) · C −10 jt (mid Rp10 jt) |
| 7 | Realisme A & cadangan | **Kas:** burn A ≤Rp1,3 jt/bln, jadi cadangan cukup untuk slip 1 bulan. **Jadwal:** dalam 6 minggu founder solo harus membangun Fase 1 (RLS, POS offline, KDS), mengurus ops Postgres self-hosted, spike perangkat, dan onboarding. Itu agresif, jadi gerbang mgg 8 sudah tepat. Masalahnya: dana siaga Rp74,7 jt belum ada, dan cadangan tidak menutup pindah paksa bila free tier gagal | +1,25 jt kontinjensi |
| 8 | Impas (burn ÷ Rp249rb) | 04-pm menghitung A 0,65 jt → 3 outlet, tetapi belum memasukkan infra setelah ada tenant berbayar. Koreksi: A 0,9 jt (VPS lokal) → 4 outlet; bila AWS 1,5 jt → 7 outlet. B 8,3 jt → 34 outlet. C 22,8 jt → 92 outlet. Sebagai info: bila AI Max 20x dihitung, perlu +16 outlet. Fee VA untuk penagihan SaaS ±Rp4,4rb/invoice (P) | info |

## Risiko free tier & mitigasi
| Risiko | Penilaian | Mitigasi wajib (pemilik) |
|---|---|---|
| Reklamasi VM idle (pilot 1 outlet → p95 CPU, jaringan, dan memori <20%) | Tinggi di akun Free, terutama staging | Upgrade ke PAYG di mgg 0 (reklamasi idle hanya berlaku untuk akun Free). Pasang budget alert $1 dan quota policy compartment maks 2 OCPU/12 GB. Jangan membuat beban palsu (devops) |
| Kuota A1 pas di batas (1.488 dari 1.500 OCPU-jam) | Sedang: satu VM tambahan, walau sementara, mematikan semua A1 | Drill restore hanya di VM staging. Staging cukup 1 OCPU/5 GB supaya ada ruang memori (devops) |
| Akun ditangguhkan sepihak atau "out of host capacity" | Rendah–sedang, tetapi dampaknya total | Buat VM di mgg 0. Salinan di OCI Object Storage tidak menolong bila akun hilang, jadi tambah salinan offsite kedua di luar Oracle tanpa kartu (Backblaze B2 10 GB atau rclone ke Google Drive (P)) selain R2. Siapkan skrip cloud-init + Compose yang sudah diuji naik di VPS lokal ≤4 jam. Kontinjensi VPS lokal ±Rp250rb/bln × 5 bln (P) (devops, PM) |
| Postgres self-hosted dikelola founder solo | Setup 1–2 hari, ops ±2–4 jam/bln (P) | **Gerbang mgg 6:** restore PITR dan `pg_dump` ke staging lulus dan RTO terukur, sebelum ada data tenant nyata. Alert disk 70% dan alert backup gagal lewat Sentry Cron. Update minor PG tiap bulan (devops) |
| SPOF saat pilot (1 VM, 1 region, 1 founder, 1 kartu) | Dapat diterima untuk pilot, tidak untuk klien berbayar | Perjanjian pilot tanpa SLA. SOP outage: POS jalan offline dan tiket dapur dicetak lokal dari tablet. Runbook + password manager dengan akses darurat untuk 1 orang tepercaya. Alert uptime ke 2 kontak (PM, devops) |
| Lokasi data (UU PDP) | Region SG berarti transfer data lintas batas | Pilih Batam bila tersedia. Bila tidak, cantumkan transfer ke SG di kebijakan privasi (PM) |

## 3 penghematan terbesar
1. **Eskalasi A→B bertahap.** Rekrut dev paruh waktu 50% (Rp7,5 jt) di bln 3–7, bukan dev penuh. Dana siaga turun dari Rp74,7 jt ke ±Rp45 jt (total A→B turun dari Rp86,7 jt ke Rp55,0 jt). Naik ke dev penuh hanya bila gerbang mgg 12 juga gagal.
2. **Tarif SDM mengikuti median pasar** (sudah diverifikasi): full-stack Rp12 jt, mid FE Rp10 jt. Hasilnya B −Rp18 jt dan C −Rp10 jt, dengan pembayaran per milestone.
3. **Kit uji dipangkas menjadi Rp0,95 jt (−Rp2,9 jt dari modal inti).** Spike mgg 1 cukup dengan:
   - XS80 80 mm (USB+BT+RJ11), sekaligus jadi printer referensi
   - 1 printer 58 mm BT kelas umum (EPPOS; bekas ±Rp150rb boleh (P))
   - adaptor OTG, 4 roll kertas, ongkir
   - dijalankan di HP Android pribadi

   Iware MP581RL (BLE) ditunda, karena printer kafe umumnya BT Classic. Tablet + stand + hub + drawer (Rp2,47 jt) baru dibeli mgg 6, dan hanya bila outlet 1 tidak punya perangkat. Drawer diuji memakai milik outlet. Penghematan kecil lain: QR stiker −Rp0,7 jt; klinik hukum gratis −Rp1,5 jt (bersyarat).

## Angka modal akhir yang disarankan (Rp jt, 7 bln, setelah koreksi)
Subtotal non-SDM 7,2 = domain 0,21 + kit 0,95 + legal 2,1 + pemasaran 3,6 + kartu 0,3. Cadangan = maks(15%, 1 bln burn) + kontinjensi free tier 1,25. Untuk B dan C, angka sebelum "/" memakai tarif 04-pm dan angka sesudahnya memakai tarif median pasar.
| Skenario | Subtotal | Cadangan | **Total** | Selisih vs 04-pm | Catatan |
|---|---|---|---|---|---|
| **A** solo | 7,2 | 2,6 | **9,7** | −2,4 | +2,6 bila meminjamkan 1 kit (→ 12,4) |
| A→B bertahap (dev 50%, bln 3–7) | 45,5 | 9,6 | **55,0** | −31,7 vs A→B | dana siaga ±45 |
| A→B penuh (mulai mgg 8) | 68,0 | 17,1 | **85,0** | −1,7 | dana siaga ±75 |
| B (tarif Rp15 / Rp12 jt) | 98,3 / 80,3 | 17,1 / 14,1 | **115,3 / 94,3** | −1,4 / −22,4 | risiko PKWT +9,9 (P) |
| C (mid FE Rp12,5 / Rp10 jt) | 212,6 / 202,6 | 36,4 / 33,9 | **249,0 / 236,5** | −0,7 / −13,2 | |

## Skenario yang disarankan
**Skenario A: Rp9,7 jt, atau Rp12,4 jt bila meminjamkan 1 kit.** Eskalasinya lewat gerbang dua tahap:
- **mgg 8:** bila DoD Fase 1 belum tercapai atau outlet 1 belum live → rekrut dev paruh waktu (dana siaga ±Rp45 jt).
- **mgg 12:** bila masih tertinggal → naik ke dev penuh (dana siaga total ±Rp75 jt).

Saya setuju dengan PM bahwa B dan C mengikat modal sebelum ada bukti pasar.

## Catatan untuk PM
- **Revisi 04-pm:**
  1. Pecah pos kit menjadi modal inti 0,95 dan bersyarat 2,47.
  2. Tambahkan kontinjensi free tier 1,25 dan biaya kartu 0,3.
  3. Tambahkan GitHub Team untuk B/C.
  4. Samakan pemicu klien besar dengan 01b (DB >3 GB, CPU p95 >60%, >20 outlet, data wajib di Jakarta, reklamasi) dan hapus rujukan basi.
  5. Masukkan gerbang uji restore mgg 6 ke jadwal.
- **Pertanyaan terbuka:**
  - Apakah founder punya kartu kredit internasional?
  - Apakah outlet 1 sudah punya tablet, printer, dan drawer?
  - KDS berupa layar atau tiket printer?
  - Sanggupkah pemilik menyediakan dana siaga ±Rp45 jt?
  - Apakah status UMK (NIB mikro) sudah ada untuk tarif merek Rp500rb?

Sumber verifikasi: [InfoQ: batas free tier OCI](https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/) · [Linuxiac: A1 dipotong setengah](https://linuxiac.com/oracle-quietly-cuts-free-tier-ampere-a1-resources-in-half/) · [Labmemo: efektif 18-8-2026](https://labmemo.com/?p=55273) · [detikINET: Redmi Pad 2 Rp1.999.000](https://inet.detik.com/consumer/d-7994491/xiaomi-resmi-luncurkan-redmi-pad-2-ini-spek-dan-harganya-di-ri) · [Indeed: gaji full-stack](https://id.indeed.com/career/full-stack-developer/salaries) · [Dealls: gaji programmer 2026](https://dealls.com/pengembangan-karir/gaji-programmer)
