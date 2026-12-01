# 06 · Mode Tanpa Modal (Rp0 sampai ada klien)
_2026-12-01 · orchestrator · keputusan pemilik: **tidak ada dana di muka maupun dana siaga**; uang hanya keluar setelah ada klien. Menggantikan angka modal di 04-pm untuk tahap uji coba._

## Pos biaya → versi Rp0
| Pos | Di 04/05 | Mode Rp0 | Konsekuensi |
|---|---|---|---|
| Infra | Oracle free + domain | Oracle Always Free; API di `api.<IP>.sslip.io` (Caddy + Let's Encrypt), frontend di `*.pages.dev` | Tanpa WAF/Tunnel & email berdomain. **Oracle tetap butuh kartu kredit untuk verifikasi** (tidak ditagih) |
| Domain | Rp0,21 jt | Tunda | URL kurang profesional saat demo |
| Kit uji | Rp0,95 jt | HP Android founder + printer/drawer milik kafe pilot | Spike printer menunggu kafe pilot; kompatibilitas belum teruji sebelum itu |
| Legal | ±Rp2,1 jt | NIB perorangan, NPWP, PSE (gratis). **Merek ditunda**; cek nama di PDKI (gratis) | Risiko nama didaftarkan pihak lain |
| Pemasaran | Rp3,6 jt | Organik: kunjungan langsung, WA, demo di kafe | Akuisisi lebih lambat |
| Payment | Rp0 | BYO-keys (KYC oleh kafe) | — |
| Cadangan / dana siaga | Rp2,6 jt / ±Rp45 jt | **Tidak ada** | Lihat aturan jadwal di bawah |
| **Total kas keluar** | Rp9,5 jt | **Rp0** | |

## Aturan pengganti dana siaga
- Tidak ada rekrut dev. Jika gerbang minggu 8 gagal → **pangkas scope** (pakai daftar MVP di 02-pm §Usulan scope) dan mundurkan jadwal, bukan menambah orang.
- Fase 2–3 (inventory, procurement, CRM, delivery, accounting) dikerjakan **setelah ada klien berbayar pertama**.
- Gerbang uji restore minggu 6 tetap wajib (biaya Rp0, mencegah kehilangan data kafe).

## Urutan belanja saat klien pertama membayar
Usul: klien pilot membayar di muka (mis. 3 bulan langganan) untuk mendanai:
1. Domain .com + Cloudflare (Rp0,21 jt/th)
2. Pendaftaran merek kelas 42, tarif UMK (Rp0,5 jt)
3. Backup offsite kedua di luar Oracle (Rp0 – kecil)
4. Perangkat uji sendiri (Rp0,95 jt), lalu infra berbayar sesuai pemicu di 01b

## Blocker
- **Kartu kredit internasional** untuk verifikasi Oracle. Tanpa itu, satu-satunya jalur Rp0 adalah server di komputer sendiri + Cloudflare quick tunnel: cukup untuk demo, **tidak layak untuk pilot** dengan data kafe nyata.
