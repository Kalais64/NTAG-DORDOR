# Backlog — Seduhin (Fase 1 sampai pilot)
_2026-12-04, status 2026-12-05 · project-manager · sumber: ROADMAP §1–§2b (hitungan & skenario), FEATURES F1–F8 (putusan supervisor r2), KEPUTUSAN §2/§7,
ADR-002 Adendum 2. Status E1 & sprint berjalan: `plan/SPRINT-00.md` + Gantt. Label `G1-x`/`F1-…` = label rencana; ID final
`<MODUL>-<nomor>` ditetapkan BA saat story ditulis (kolom Story)._

**Prioritas:** P0 = Sprint 0/E1 · P1 = wajib sebelum go-live pilot · P2 = Fase 1, kandidat pangkas (urutan KEPUTUSAN §7: QR → KDS
tiket saja → rekap harian) · P3 = dikerjakan selama pilot. **Peran:** BE backend, FE frontend, DO devops. Story ≤1 hari agen.

## A. Sprint 0 (E1, 9 story, P0)
PLATFORM-001/002/003, CORE_IAM-001, CORE_CATALOG-001, CORE_SHIFT-001, CORE_POS-001/002/003 — status di `plan/SPRINT-00.md`.

## B. Onboarding pilot (G1): wajib sebelum kafe pertama masuk (P1; semua butuh lapisan platform + E1)
| Label | Story | Judul · isi minimum | Modul | BP/BR | Peran | Dependensi | Status |
|---|---|---|---|---|---|---|---|
| G1-0 | PLATFORM-004 | Provisioning tenant (CLI) · ADR-002 + Adendum 1 | platform, IAM | BP-01.S1 | BE, DO | E1 | Done (PR #4, 4 Des) |
| G1-1 | — | Buat outlet · kuota, status `setup`, `OutletCreated` | CORE_IAM | BP-01.S2, BR-01-2 | BE | G1-0 | Belum ditulis |
| G1-2 | — | Login backoffice + ganti kata sandi wajib · akun global via fungsi `sys_fn` | CORE_IAM | BP-01.S5 | BE, FE | G1-0, F1-PLT-1 | Belum ditulis |
| G1-3 | — | Pairing perangkat · fungsi `sys_fn`, token perangkat; AC: `CoreIam.recordPosDevicePaired` (U3) | CORE_DEVICE | BP-01.S6 | BE, FE | G1-1, G1-2, domain | Belum ditulis |
| G1-4 | — | Setelan default outlet: handler `OutletCreated` idempoten di core-pos (pajak; seed metode bayar `code`: `cash`/`qris_static`/`edc` aktif, ojol nonaktif, F7) dan core-shift | CORE_POS, CORE_SHIFT | BP-01.S3/S7, BR-01-7 | BE | G1-1, F1-PLT-2/3, F1-PLT-5 | Belum ditulis |
| G1-5 | — | Form setelan pajak outlet, satu form semua field `outlet_tax_settings` (U4) · audit, berlaku order baru | CORE_POS | BP-01.S3, BR-01-7 | BE, FE | G1-2, G1-4 | Belum ditulis |
| G1-5b | — | Halaman setelan Owner (satu halaman dengan G1-5): metode bayar aktif + ref QRIS, cetak otomatis `auto_print` per rute, shift, profil & struk (B7). Tertinggal → turun ke CLI | CORE_POS, CORE_SHIFT, CORE_DEVICE | BR-01-8, ERD §5 | FE (1 halaman), BE per modul pemilik setelan | G1-4, G1-5, G1-10 | Belum ditulis |
| G1-6 | — | Staf + 5 peran bawaan BR-01-6 + PIN (U2) · editor peran ditunda | CORE_IAM | BP-01.S5, BR-01-2/6 | BE, FE | G1-2 | Belum ditulis |
| G1-7 | — | Katalog CSV ekspor → edit → impor, upsert per `sku`, tanpa hapus (U1) · + kolom modifier/`is_default` (F3); ubah harga teraudit | CORE_CATALOG | BP-02.S1–S3 | BE | G1-2, F1-CAT-1/2 | Belum ditulis |
| G1-8 | — | `setup` → `active` = AC di G1-3/G1-6 (≥1 perangkat POS + ≥1 kasir), bukan story | CORE_IAM | BR-01-2 | — | G1-3, G1-6 | AC |
| G1-9 | — | Reset kata sandi oleh operator (CLI) · `--tenant-code`, `--note`, advisory lock, audit | platform, IAM | ADR-002 Ad. 2 | BE | G1-0 | Belum ditulis |
| G1-10 ×2 | — | Cetak struk saja (U5): `PrinterAdapter`, `print_job`, facade `enqueuePrint`, `auto_print` (F2; iPad = tombol Cetak). **AC:** di iPad nyata (Safari, Home Screen) ketukan "Cetak" memanggil `window.print()` sinkron di handler ketukan (tanpa `await` sebelumnya) dan dialog AirPrint muncul tanpa diblokir (KEPUTUSAN §3) | CORE_DEVICE | BP-04, BR-04-15 | FE, BE | G1-3, F1-PLT-4 | Belum ditulis |
| G1-11 | — | CLI operator: izin & batas diskon per peran (C3) + aktif/nonaktif modul per outlet (C4: cek matrix, `OutletModuleEnabled/Disabled`, audit); satu branch dengan F1-PLT-5 | platform, CORE_IAM | BR-01-3/6, ADR-002 Ad. 2 | BE | G1-0, G1-6, F1-PLT-5 | Belum ditulis |

## C. Fase 1 lainnya
| Label | Blok · isi | Story | Prio | Peran | Dependensi | Status |
|---|---|---|---|---|---|---|
| F1-PLT-1..6 | Platform: refresh token, relay outbox `seq` ×2, SSE, ModuleGuard (`@RequiresModule`, cache, F1-PLT-5), audit. **AC F1-PLT-5:** matrix modul (tepi butuh aktif/mendengar + tepi inti, ARCH §2) + katalog event di `packages/contracts`, dengan test yang gagal bila ada siklus atau pemancar→pendengar tanpa tepi; **harus selesai sebelum pendengar event pertama (G1-4)**, tindak lanjut ADR-001 §3 | 6 | P1 | BE, DO | E1 | Belum ditulis |
| F1-PLT-7 | Job pg-boss pembersihan rekaman idempotensi kedaluwarsa (worker `app`, hak `pgboss` sesuai ADR-001 Amandemen 1). **Tenant context (putusan orchestrator):** fungsi `sys_fn` `platform.purge_expired_idempotency(batch int)`: `search_path` terkunci, REVOKE PUBLIC, EXECUTE hanya ke role yang menjalankan job; isi hanya `DELETE … WHERE expires_at < now()` berbatas batch, mengembalikan jumlah baris, audit ringkas per run: **satu baris `platform.audit_log` per tenant yang tersentuh** (`tenant_id` = tenant pemilik rekaman yang dihapus, `outlet_id` NULL, `actor_label`=`job:purge-idempotency`, `action`=`idempotency.purge`, `after`={`deleted`: n, `run_id`}), ditulis fungsi yang sama dalam transaksi yang sama; tenant tanpa rekaman terhapus tidak diaudit, tidak pernah ada baris audit tanpa `tenant_id`; pemanggil dibatasi test sumber (pola MINT_ALLOWED). Fan-out per tenant ditolak: butuh enumerasi tenant lintas RLS (permukaan lebih luas) | 1 | P1 | BE | PLATFORM-003, F1-PLT-2/3 (relay/worker), penjadwal `sys_boss` ADR-001 Amandemen 1 butir 3 | Belum ditulis |
| F1-IAM-1 | Buka kunci PIN oleh Manager (`iam.pin.unlock`) + batas gagal PIN lanjutan (setelan `auth.pin_*`); syarat pilot review CORE_IAM-001 | 1 · `CORE_IAM-002` | P1 | BE, FE | CORE_IAM-001; paralel G1-6 | Ready (supervisor) |
| F1-IAM-2 | Cek status user per request (nonaktif/dicabut dari outlet) | 1 · `CORE_IAM-003` | P1 | BE | CORE_IAM-001; **merge paling lambat bersama G1-6** | Ready (supervisor) |
| F1-CAT-1..3 | Modifier ×2 (`min/max_select`, `is_default`, F3), stok habis. Harga per outlet ditunda (F4: jalur tulis saja; `outlet_price.price` tetap kolom nullable, tanpa migrasi) | 3 | P1 | BE, FE | CORE_CATALOG-001 | Belum ditulis |
| F1-POS-1..8 | Modifier di keranjang, diskon, open bill ×2, QRIS statis/EDC (+ nominal cepat F8), void, refund penuh, CASL outlet | 8 | P1 | BE, FE | F1-CAT-1/2, G1-6 | Belum ditulis |
| F1-SH-1..3 | Kas masuk/keluar, tutup shift ×2 + `ShiftTenderPort` + laporan shift via `enqueuePrint` | 3 | P1 | BE, FE | CORE_SHIFT-001, G1-10 | Belum ditulis |
| F1-OFF-1..5 | Snapshot Dexie, antrean + sinkron ×2, buka shift/PIN offline, cetak lokal. **AC (tindak lanjut CORE_IAM-003 out-of-scope):** antrean order offline dari staf yang kemudian dinonaktifkan tidak macet di 401 dan tidak hilang; ditandai untuk review manager | 5 | P1 | FE, BE | ADR offline + cetak, G1-10 | Belum ditulis |
| F1-REP-1..2 | Dasbor hari ini + rekap per tanggal & daftar nota (B2–B3) | 2 | P2 (pangkas ke-3) | BE, FE | F1-POS, F1-SH | Belum ditulis |
| F1-REP-3 | Ekspor CSV rentang tanggal (B4, bahan SPTPD) · **tenggat: sebelum akhir bulan kalender pertama pilot** | 1 | P3 | BE, FE | F1-REP-1/2 | Belum ditulis |
| F1-KDS-1..3 | Layar ×2 (bump 1 ketuk, F1) + tiket cetak | 3 | P2 (pangkas ke-2) | BE, FE | F1-PLT-4, G1-10, F1-PLT-5 | Belum ditulis |
| F1-QR-1..6 | QR self-order + tombol "Siap" kasir (P23) | 6 | P2 (pangkas ke-1) | BE, FE | F1-POS, F1-PLT-5 | Belum ditulis; Gantt: cut |

**Perbaikan kecil di luar hitungan:** bug BR-04-16 — `applyCashRounding` (`packages/contracts/src/pos/pricing/compute.ts:153`) menghasilkan payable 0 → `payment_money_ck` gagal → 500. Diperbaiki dalam scope CORE_POS-001 · BE (sesi utama) · P0.

**Total Fase 1: 53 story** (di luar 9 story E1) = G1-0 (1) + G1 lain (12) + C (40) · **52 sebelum go-live** (F1-REP-3 selama pilot).
**Skenario pangkas QR** (−6 F1-QR): **47 total / 46 sebelum go-live**, diputuskan di gerbang scope minggu 4 (28 Des).
Sisa per 5 Des: 51 (52 sebelum go-live termasuk PLATFORM-004 Done) · 45 (46) dengan pangkas QR. Kalibrasi: `plan/EVAL-SPRINT-00.md`.
Hitungan per blok & skenario: ROADMAP §2b.

## D. Urutan & paralel
G1-11 setelah G1-0 (pola CLI + `sys_fn` sama), paralel dengan G1-9 · G1-5b setelah G1-4/G1-5/G1-10 · F1-IAM-1 paralel G1-6 (BE IAM), F1-IAM-2 merge ≤ G1-6 ·
F1-PLT-5 sebelum G1-4 · F1-PLT-7 setelah F1-PLT-2/3 ·
F1-CAT-1/2 (F3) sebelum G1-7 · F1-PLT-5 + G1-11 satu branch (guard tanpa jalur aktivasi tak bisa diuji) · kontrak Zod disepakati
sebelum FE mulai (MSW). **Blok berisiko lebih awal (mg 2–4):** ADR offline + cetak → ≥1 story offline/SSE/cetak Done sebelum gerbang scope 28 Des (SSE/pairing setelah domain). Target ketuk diukur Playwright Chromium + WebKit, lalu dikonfirmasi di tablet Android dan iPad nyata.

## E. Ditunda pasca-pilot (pagar scope, +0; FEATURES kelas N)
Jalur tulis harga per outlet, refund parsial, split tender, buka laci tanpa transaksi, kalkulator per pecahan, tombol Tutup Hari manual
(job BR-09-2 tetap), editor peran, UI CRUD katalog, toggle modul di backoffice, Midtrans (Tahap 3), modul Fase 2–3.
