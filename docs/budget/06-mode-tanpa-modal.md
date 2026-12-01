# 06 · Mode Tanpa Modal (Rp0 sampai ada klien)
_2026-12-01 · orchestrator · keputusan pemilik: **tidak ada dana di muka maupun dana siaga**; uang hanya keluar setelah ada klien. Menggantikan angka modal di 04-pm untuk tahap uji coba._

## Pos biaya → versi Rp0
| Pos | Di 04/05 | Mode Rp0 | Konsekuensi |
|---|---|---|---|
| Infra | Oracle free + domain | **Tanpa kartu kredit** (Oracle gugur): PC/mini PC founder + Docker Compose + Cloudflare Tunnel, frontend di Cloudflare Pages, backup USB + Google Drive. Detail: `01c-devops-tanpa-kartu.md` | Tanpa SLA: listrik/internet rumah jadi titik gagal; POS tetap jalan offline. Listrik ±Rp15rb/bln (P) |
| Domain | Rp0,21 jt | `.biz.id` Rp9.900 th-1 (perpanjang ±Rp60rb), dibayar transfer lokal | Dibutuhkan untuk Tunnel bernama |
| Kit uji | Rp0,95 jt | HP Android founder + printer/drawer milik kafe pilot | Spike printer menunggu kafe pilot; kompatibilitas belum teruji sebelum itu |
| Legal | ±Rp2,1 jt | NIB perorangan, NPWP, PSE (gratis). **Merek ditunda**; cek nama di PDKI (gratis) | Risiko nama didaftarkan pihak lain |
| Pemasaran | Rp3,6 jt | Organik: kunjungan langsung, WA, demo di kafe | Akuisisi lebih lambat |
| Payment | Rp0 | BYO-keys (KYC oleh kafe) | — |
| Cadangan / dana siaga | Rp2,6 jt / ±Rp45 jt | **Tidak ada** | Lihat aturan jadwal di bawah |
| **Total kas keluar** | Rp9,5 jt | **±Rp10rb + listrik** | Sisa anggaran Rp500rb khusus akuisisi klien pertama |

## Aturan pengganti dana siaga
- Tidak ada rekrut dev. Jika gerbang minggu 8 gagal → **pangkas scope** (pakai daftar MVP di 02-pm §Usulan scope) dan mundurkan jadwal, bukan menambah orang.
- Fase 2–3 (inventory, procurement, CRM, delivery, accounting) dikerjakan **setelah ada klien berbayar pertama**.
- Gerbang uji restore minggu 6 tetap wajib (biaya Rp0, mencegah kehilangan data kafe).

## Urutan belanja saat klien pertama membayar
Usul: klien pilot membayar di muka (mis. 3 bulan langganan) untuk mendanai:
1. VPS lokal Biznet Gio NEO Lite (Rp80–109rb/bln, data di Indonesia, bayar transfer (P)) — pindahkan server dari PC founder
2. Pendaftaran merek kelas 42, tarif UMK (Rp0,5 jt)
3. Domain .com bila perlu citra lebih profesional (Rp0,21 jt/th)
4. Perangkat uji sendiri (Rp0,95 jt); AWS Jakarta hanya saat pemicu klien besar (01-devops)

## Jawaban 3 pertanyaan terbuka 01c
| Pertanyaan | Jawaban | Cara / jebakan |
|---|---|---|
| Tunnel tanpa kartu? | **Ya**, lewat jalur CLI | `cloudflared tunnel login` → `tunnel create` → `tunnel route dns` → `config.yml`. Jangan onboarding Zero Trust di dashboard (itu yang meminta data pembayaran). Quick tunnel `trycloudflare.com` **tidak mendukung SSE**, jadi tidak bisa untuk KDS |
| NS `.biz.id` ke Cloudflare? | **Ya** | `biz.id` ada di Public Suffix List (diverifikasi, baris 1407), jadi `nama.biz.id` diterima Cloudflare sebagai zona free. Ganti NS di panel registrar. Syarat PANDI: KTP |
| rclone Google Drive tanpa billing? | **Ya** | Pakai client ID bawaan rclone, tanpa membuat project Google Cloud. Jika memakai OAuth client sendiri, set consent screen ke *In production*: mode *Testing* membuat token kedaluwarsa tiap 7 hari dan backup diam-diam berhenti. Jangan pakai service account (tidak punya kuota Drive). Pasang alert backup gagal |

Kafe pilot harus diberi tahu: server di mesin pribadi, tanpa SLA.
