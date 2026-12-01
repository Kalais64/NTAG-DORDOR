# 02 · Anggaran Backend: AI coding, payment, notifikasi, lisensi
_2026-12-01 · backend-engineer · kurs Rp17.700/USD + PPN PMSE 11% (= Rp19.647/USD, sama dengan 00/01) · harga diverifikasi 1 Des 2026 · **(P)** = perkiraan_

| item | A/B/C | sekali bayar Rp | bulanan Rp | bulan aktif | pemicu beli | sumber/(P) |
|---|---|---|---|---|---|---|
| Claude Max 20x founder ($200; di halaman harga berlabel "Ultra") | A | 0 | 3.929.400 | 1–7 | Sekarang. Turun ke Max 5x bila pemakaian limit mingguan <50% selama 2 mgg | [claude.com/pricing](https://claude.com/pricing) |
| Claude Max 5x founder, PO + dev paruh ($100) | B | 0 | 1.964.700 | 1–7 | Sekarang. Naik ke 20x hanya bila limit tersentuh ≥2 mgg berturut | idem |
| Claude Max 5x dev kontrak ($100) | B | 0 | 1.964.700 | 1–7 | Hari pertama kontrak; dibatalkan saat kontrak selesai | idem |
| Claude Pro founder sebagai PO ($20) | C | 0 | 392.940 | 1–7 | Sekarang | idem |
| Claude Max 5x senior BE+DevOps | C | 0 | 1.964.700 | 1–7 | Hari pertama kontrak | idem |
| Claude Max 5x mid FE | C | 0 | 1.964.700 | 1–4 (P) | Hari pertama kontrak; berhenti saat tim turun ke 1 dev di masa pilot | idem; durasi dari §2 PM |
| API Claude pay-as-you-go (pembanding, **tidak dibeli**) | – | 0 | ±17,7–35 jt (P) | – | Hanya untuk fitur AI di dalam produk (tidak ada di MVP) | Opus 5.5 $4/$20 per MTok; agen paralel ±$40–80/hari kerja (P) → 4–9x Max 20x |
| Payment gateway, model **BYO-keys** (Midtrans atau Xendit) | ABC | 0 | 0 | – | Sandbox gratis; MDR dipotong dari settlement akun tenant | [Midtrans biaya](https://docs.midtrans.com/docs/how-much-does-midtrans-charge-for-its-payment-service): tanpa biaya implementasi/pemeliharaan |
| xenPlatform sub-account activity fee (**hanya bila model platform dipilih**) | ABC | 0 | 27.750 per tenant aktif (Rp25.000 + PPN) | 2–7 | Transaksi live pertama tenant pilot | [Xendit xenPlatform fee](https://help.xendit.co/hc/en-us/articles/4413990486041-How-Much-is-XenPlatform-Fee) |
| WhatsApp Business (Cloud API Meta langsung, tanpa BSP) | ABC | 0 | 0 (ditunda) | – | Lihat "ditunda" | [Meta pricing](https://developers.facebook.com/docs/whatsapp/pricing) |
| Email transaksional (SES) | – | – | dihitung di 01-devops | – | Hindari hitung ganda | 01-devops |
| Lisensi library stack | ABC | 0 | 0 | – | – | registry npm (dicek 1 Des 2026), lihat bawah |

**Subtotal 7 bulan (model BYO-keys):** **A Rp27.505.800** · **B Rp27.505.800** · **C Rp24.362.280**.
Bila model xenPlatform dipilih dan platform menanggung fee: +Rp166.500 (1 tenant) s.d. +Rp499.500 (3 tenant). Biaya kartu luar negeri dan selisih kurs bank (±1–3%, (P)) belum dimasukkan; ditanggung cadangan PM.

**Catatan AI.** Subscription jauh lebih hemat dari API untuk agen paralel yang intensif. Max 20x adalah satu-satunya tier tanpa limit 5 jam untuk akun terverifikasi, jadi hanya skenario A yang membutuhkannya. Team Premium ($125/seat, min 2 seat) memberi tagihan terpusat dan offboarding kontraktor yang rapi, tetapi menambah +$25/seat: B +Rp6,9 jt dan C +Rp6,1 jt untuk 7 bulan (termasuk founder pindah dari Pro ke seat Standard). Bila memakai Max individual, setel opt-out training data di akun.

**Payment (biaya ditanggung tenant, bukan kita).** Midtrans dan Xendit sama-sama tanpa biaya setup dan bulanan. Sejak 1 Okt 2026, MDR QRIS adalah 0% untuk transaksi ≤Rp100rb (semua kategori merchant) dan ≤Rp500rb untuk usaha mikro. Di atas batas itu tarifnya 0,7% (usaha mikro 0,3%). MDR dibayar merchant dan tidak boleh dibebankan ke konsumen ([BI](https://www.bi.go.id/id/publikasi/ruang-media/news-release/Pages/sp_2815926.aspx), [BCA](https://www.bca.co.id/id/informasi/news-and-features/2026/09/01/18/50/informasi-penyesuaian-merchant-discount-rate-mdr-transaksi-qris)). Mayoritas nota kafe di bawah Rp100rb, jadi biaya QRIS mendekati Rp0. VA ±Rp4.000/trx + PPN. E-wallet direct 1,5–2% (P, sumber pihak ketiga). Pada BYO-keys, tenant menanggung MDR dan KYC-nya sendiri; biaya platform Rp0. Pada xenPlatform, dokumen terbaru menyebut MDR dipotong dari sub-account, sedangkan activity fee Rp25rb/bln ditagihkan ke akun platform; fee ini bisa diteruskan lewat fee rule atau split, tetapi split dikenai biaya in-house transfer (P). **Rekomendasi pilot:** BYO-keys, karena biaya Rp0, tidak perlu rekonsiliasi fee, dan tidak memegang dana tenant.

**Lisensi.** Semua OSS: NestJS 12 + platform-fastify + event-emitter (MIT), drizzle-orm (Apache-2.0) dan drizzle-kit (MIT), pg-boss (MIT), Zod 4 (MIT), TanStack Router/Query (MIT), Tailwind 4 (MIT), shadcn (MIT), Dexie (Apache-2.0), Vitest, Testcontainers, Turborepo, Vite, React (MIT), Playwright (Apache-2.0), lucide (ISC), PostgreSQL License. Add-on berbayar yang **jangan** dipakai: Dexie Cloud, NestJS Devtools/Mau, tema atau blok shadcn premium.

## Ditunda + pemicunya
- **WhatsApp:** utility Rp356,65/pesan + PPN ≈ Rp396 (tarif Juli 2026; Qontak mencantumkan Rp366,65, (P)). Sejak 1 Okt 2026 utility template ditagih juga di dalam jendela 24 jam. Struk WA untuk 100 trx/hari ≈ Rp1,2 jt/bln per outlet, padahal Majoo Starter hanya Rp249rb. Di MVP, struk cukup lewat link/QR (Rp0) atau email. **Pemicu:** MOD_CRM aktif atau tenant mau membayar add-on (biaya diteruskan ke tenant). Pakai Cloud API langsung; BSP baru dipertimbangkan bila butuh inbox CS.
- **Penagihan langganan SaaS ke tenant (gateway milik kita):** Rp0 selama pilot gratis. **Pemicu:** tenant berbayar pertama.
- **Upgrade Max 5x → 20x (B/C) atau Team Premium:** pemicunya sudah dicantumkan di tabel.

## Pertanyaan
1. Model payment: BYO-keys (rekomendasi) atau xenPlatform?
2. Untuk B/C: Max individual yang dibayari perusahaan, atau Team Premium (lebih mahal, offboarding rapi)?
3. Apakah dev kontrak di skenario B/C sudah punya langganan AI sendiri (kita cukup reimburse atau tidak perlu bayar)?
