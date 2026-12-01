# 00 · Rencana Perhitungan Modal Awal
_2026-12-01 · project-manager · dasar: research/stack/00–02, ARCHITECTURE.md · kurs Rp17.700/USD, harga luar negeri + PPN PMSE 11% (sama dengan 01-devops) · **(P)** = perkiraan, wajib diverifikasi_

## 1. Definisi modal awal (diputuskan)
- **Cakupan 7 bulan kas keluar:** minggu 0 (2 mgg legal/KYC, paralel) + **14 mgg bangun** (Fase 1–3) + **3 bln runway pilot** setelah mgg 14. Pilot lunak 1 outlet mulai mgg 7 (selesai Fase 1), jadi prod berbayar mulai mgg 6.
- **Alasan:** 3 bln = 3 siklus tutup buku (BP-09), cukup data untuk keputusan harga & konversi; KYC (7–15 hari) dan akses aggregator di luar kendali tim; 02-pm menilai scope penuh bisa ±2x untuk 2 dev, jadi slip harus dibiayai.
- **Pendapatan diasumsikan Rp0** (pilot gratis/diskon). Pendapatan pilot adalah bonus, bukan pengurang modal.
- **Rumus:** Σ sekali-bayar + Σ(bulanan × bulan aktif) + cadangan; **cadangan = maks(15% subtotal, 1 bulan burn penuh)**.
- **Di luar cakupan:** biaya setelah bulan 7, perangkat POS milik tenant, gaji dan biaya hidup founder (keputusan pemilik: tidak diambil dari modal).
- **Pembaruan tahap 2 (arahan pemilik):** langganan AI tidak dihitung dalam modal (hanya dicatat). Uji coba berjalan di free tier, dan biaya AWS di 01-devops menjadi *biaya pemicu klien besar*, bukan modal awal. Model payment = BYO-keys. Hasil konsolidasi ada di `04-pm.md`.

## 2. Skenario tim (asumsi awal PM, angka gaji (P) dari 02-pm)
| Skenario | Komposisi | Konsekuensi jadwal | SDM kas / bln |
|---|---|---|---|
| **A** Solo + AI | Founder full-stack + agen AI | Fase 1–2 realistis dalam 14 mgg; Fase 3 kemungkinan bergeser ke masa pilot | Rp0 gaji; AI tier tertinggi |
| **B** Founder + 1 dev | Founder = PO + dev paruh; 1 dev full-stack TS kontrak | Fase 1 jadi 8–9 mgg, Fase 3 dipangkas | Rp12–18 jt × 7 bln |
| **C** Founder + 2 dev | Founder = PO; senior (BE+DevOps) + mid (FE) | Roadmap 14 mgg penuh | Rp18–25 jt + Rp10–15 jt; turun ke 1 dev saat pilot |
Semua dev kontrak per fase (PKWT/freelance), bisa dihentikan setelah fase. PKWT: tambah ±10–11% (BPJS) + THR prorata (P).

## 3. Kategori biaya, pemilik, asumsi awal
| # | Kategori | Pemilik | Asumsi awal / cakupan |
|---|---|---|---|
| 1 | SDM | PM (tahap 2) | §2 |
| 2 | Infra, domain, email, CI, monitoring | devops-engineer | AWS Jakarta ±$35–50/bln pilot (01-devops), Cloudflare/Sentry/GitHub free |
| 3 | Langganan AI coding, layanan API pihak ketiga (payment, notifikasi) | backend-engineer | AI = biaya terbesar non-SDM di skenario A |
| 4 | Perangkat uji, tools desain/FE | frontend-engineer | Android saja (iPad tidak dibeli) |
| 5 | Legal & perizinan | PM (tahap 2) | **Diperbarui:** tanpa badan hukum. NIB perorangan + PSE + NPWP: Rp0. Merek hanya kelas 42 dengan tarif UMK Rp0,5 jt (umum kini Rp2,8 jt per PP 30/2026); kelas 9 ditunda. Dokumen hukum Rp1,6 jt. PT ditunda sampai pemicunya terjadi (lihat 04-pm §2) |
| 6 | Pemasaran pilot minimal | PM (tahap 2) | Landing page statis (Rp0), cetak QR meja/akrilik, transport onboarding on-site; insentif = langganan gratis (bukan kas). Rp3–6 jt (P) |
| 7 | Cadangan | PM, diuji supervisor | Rumus §1 |

## 4. Penugasan
Format wajib file 01–03 (≤40 baris): tabel `item | A/B/C | sekali bayar Rp | bulanan Rp | bulan aktif (1–7) | pemicu beli | sumber/(P)` → subtotal per skenario → "ditunda + pemicunya" → pertanyaan. Tahap 1 (01–03) paralel, tahap 2 PM, tahap 3 supervisor.

| Peran | File | Pertanyaan spesifik |
|---|---|---|
| devops-engineer | `docs/budget/01-devops.md` | (1) Biaya per bulan 1–7: kapan staging & prod mulai menagih (target prod mgg 6)? (2) Free tier/kredit yang bisa dipakai: AWS Free Tier akun baru, AWS Activate, GitHub Free vs Team (menit Actions repo private cukup?), GHCR, Sentry, Cloudflare, uptime check. (3) Domain .com vs .id/.co.id (syarat dokumen, harga perpanjangan) + email domain (forwarding Cloudflare vs Zoho/Google Workspace) + email transaksional (SES). (4) Biaya variabel per outlet tambahan. (5) Selisih 7 bulan AWS Jakarta vs Railway+Neon. |
| backend-engineer | `docs/budget/02-backend.md` | (1) Harga & batas pemakaian langganan AI coding (Claude Pro/Max/Team vs API pay-as-you-go) dan seat per skenario; apakah agen paralel ala tim ini butuh tier tertinggi? (2) Midtrans vs Xendit: biaya setup/bulanan, MDR QRIS/VA saat pilot, siapa yang menanggung di model BYO-keys vs xenPlatform. (3) Notifikasi: WhatsApp Business API per pesan vs email; perlu di MVP atau tunggu MOD_CRM? (4) Pastikan semua library OSS (lisensi berbayar = Rp0?). |
| frontend-engineer | `docs/budget/03-frontend.md` | (1) Kit uji minimum: tablet Android (spek min PWA POS+KDS), 2–3 printer thermal 58/80 mm (BT/LAN/USB) untuk spike mgg 1, cash drawer RJ11 via printer, stand; harga baru vs bekas vs sewa. (2) Dua angka untuk perangkat pilot: dipinjamkan kita vs dibeli tenant. (3) Tools: cukup Figma free? Play Store $25 hanya jika butuh TWA (pemicu: Web Bluetooth/kiosk gagal). (4) Usulkan 1 perangkat referensi terkunci agar tak beli ganda. |
| project-manager | `docs/budget/04-pm.md` | Konsolidasi: SDM, legal, pemasaran, arus kas per bulan per skenario, cadangan, rekomendasi skenario. |
| supervisor | `docs/budget/05-supervisor.md` | Uji: (1) tiap baris punya opsi gratis/sewa/bulanan yang dilewatkan? (2) tahunan hanya sah bila harga tahunan < bulan terpakai × harga bulanan; (3) ada pembelian sebelum pemicunya? (4) hitung ganda antar file (domain, GitHub, Sentry, seat AI); (5) biaya tersembunyi: PPN PMSE, buffer kurs, BPJS/THR, ongkir, biaya kartu luar negeri; (6) verifikasi 3 item terbesar per skenario ke sumber; (7) realisme skenario A vs jadwal & cukupkah cadangan menutup slip 1 bulan; (8) burn pasca-pilot ÷ Rp249rb (Majoo Starter) = outlet berbayar untuk impas. Output: 3 penghematan terbesar + skenario yang disarankan. |

## 5. Prinsip efisiensi (berlaku di semua file)
Biaya variabel > tetap · gratis/free tier dulu · sewa > beli · bulanan > tahunan kecuali lolos uji (2) supervisor · tidak membeli sebelum pemicunya terjadi · setiap angka punya sumber atau ditandai (P).

## Pertanyaan terbuka (pemilik produk)
~~Badan usaha~~ (belum ada, perorangan) · ~~biaya hidup founder~~ (tidak) · ~~payment~~ (BYO-keys) · ~~skenario~~ (PM merekomendasikan A dengan gerbang eskalasi ke B, lihat 04-pm §6) · Masih terbuka: jumlah outlet pilot dan perangkatnya · definisi "klien besar" · dana siaga eskalasi.
