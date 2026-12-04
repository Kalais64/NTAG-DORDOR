# Roadmap — Seduhin (peta jangka panjang)
_2026-12-02, diperbarui 2026-12-04 (seleksi fitur F1–F8, BACKLOG) · project-manager · dikoreksi supervisor, disetujui orchestrator · sumber: KEPUTUSAN, ARCHITECTURE, ADR-001,
ADR-002, processes/README, ERD §2, METODE, SPRINT-00, LOG, stories. Minggu ke-1 = 1 Des 2026._

## 1. Tahap
| Tahap | Tujuan | Modul | Gerbang lanjut | Pemicu biaya | Minggu |
|---|---|---|---|---|---|
| 0. Sprint 0 (E1) | BP + ERD disetujui (selesai), metode terbukti pada 1 alur tipis | platform (tenancy, idempotensi), IAM PIN, SHIFT buka, CATALOG baca, POS tunai | Gerbang metode (akhir mg 2): 9 story E1 DoD, E3 tertangkap, SIT-00 LULUS | Rp0. Uji perangkat lewat quick tunnel (satu origin, API di `/api`), hanya S0/E1 | 1–2 |
| 1. Fase 1 MVP | Semua alur kafe kecil berjalan di Android + iPad | +platform (refresh, outbox relay `seq`, SSE, ModuleGuard, audit, **PLATFORM-004** provisioning tenant lewat fungsi teraudit, wajib sebelum onboarding pilot; E1 tetap seed), DEVICE (pairing, cetak online/offline), POS (modifier, diskon, open bill, QRIS statis/EDC, void/refund, offline), SHIFT tutup, REPORT, KDS, TABLE_QR | Gerbang scope mg 4: proyeksi pilot ≤ mg 10, bila tidak pangkas QR → KDS tiket → rekap harian. Keluar: SIT + regresi LULUS, uji restore backup lulus | Domain Rp9.900 wajib sebelum story SSE/offline/pairing pertama (waktu beli: **menunggu pemilik**); listrik ±Rp15rb/bln | 3–8 rencana awal; proyeksi realistis 53 story di luar E1 (52 sebelum go-live) → selesai mg 11–14, atau 47/46 dengan pangkas QR → mg 10–13 (§2b) |
| 2. Pilot 1 outlet | Data kafe nyata di server rumah, tanpa SLA | Fase 1 (setelah pangkas bila perlu) | ≥4 mg tanpa transaksi hilang, 0 bocor tenant, kas = laporan, kafe bersedia bayar | Maks Rp500rb akuisisi; kafe memakai tablet sendiri + 1 Android Print Station bila iPad | go-live mg 11–15 realistis (mg 15 = pekan Lebaran → ±mg 16); ≤ mg 10 hanya bila QR + KDS dipangkas penuh dan ≥7,5 story/mg (§2b); G1 lengkap dulu (`BACKLOG.md` §B); ekspor CSV sebelum akhir bulan kalender pertama pilot |
| 3. Klien berbayar pertama | Operasi stabil di VPS lokal | Midtrans (`PaymentProvider`, BYO-keys); hardening | Invoice pertama dibayar → pindah VPS lewat latihan restore; server rumah jadi staging | Urutan KEPUTUSAN §8: VPS Rp80–109rb/bln → merek → .com → printer → Apple Dev | ±14–16 |
| 4. Fase 2–3 | Modul opsional sesuai permintaan klien berbayar | INVENTORY → CRM → PROCUREMENT → ACCOUNTING → DELIVERY | Per modul: tepi matrix sesuai ADR-001, story Ready, klien meminta | Tidak ada infra baru; aggregator bisa butuh kemitraan/badan usaha | F2 ±8–12 mg, F3 ±6–10 mg |
| 5. Klien besar (AWS) | Skala & residensi data | sama (topologi tetap) | Pemicu: >20 outlet, DB >3 GB, CPU p95 >60%, atau data wajib Jakarta; latihan migrasi VPS → RDS lulus | ±Rp0,9–1 jt/bln (butuh kartu/akun bayar) | pemicu, bukan jadwal |

## 2. Peta modul & dependensi (urutan bangun; `→` butuh aktif, `⇢` mendengar bila aktif, ADR-001)
| # | Modul | Butuh | Fase | Titik utang teknis untuk modul berikutnya |
|---|---|---|---|---|
| 0 | Lapisan platform | — | 1 | Relay tunggal + `outbox_event.seq`; `sys_relay` hanya di outbox + INSERT job `pgboss` dalam satu transaksi (ADR-001); allowlist RLS `platform.account` (K11); fungsi `SECURITY DEFINER` milik `sys_fn` (ADR-002) |
| 0b | PLATFORM-004 provisioning tenant (BP-01.S1) | platform, IAM | 1 | Fungsi teraudit pertama dengan pola ADR-002, dipakai ulang oleh pairing. Story ditulis BA; selesai sebelum onboarding pilot |
| 1 | CORE_IAM | platform | 1 | Otorisasi outlet (CASL) belum punya story; owner lintas outlet bergantung padanya |
| 2 | CORE_DEVICE | IAM | 1 | Cetak online/offline sudah diputuskan (K6); penebusan `pairing_code` lewat fungsi `sys_fn` (ADR-002); masa berlaku token perangkat → story pairing |
| 3 | CORE_CATALOG | IAM | 1 | `order_line_modifier` wajib simpan `modifier_option_id` (resep F2); snapshot offline integer `version`; jalur tulis harga per outlet ditunda (`outlet_price.price` kolom nullable sudah ada, tanpa migrasi) → story sebelum outlet ke-2 |
| 4 | CORE_SHIFT | IAM, DEVICE | 1 | Port `ShiftTenderPort` milik core-shift, diimplementasi core-pos (memutus siklus SHIFT↔POS, BP-03); `BusinessDayClosed` memicu REPORT & reset stok habis; buka shift offline |
| 5 | CORE_POS | CATALOG, SHIFT, DEVICE | 1 | `OrderPaid` v1 tanpa baris → INVENTORY/CRM perlu facade baca atau `OrderPaid.v2`; `ManualProvider` lewat `PaymentProvider` |
| 6 | CORE_REPORT | POS, SHIFT (view `reporting.*`) | 1 | View `reporting.*` dibuat modul sumber sejak awal; tanpa join lintas schema |
| 7 | MOD_KDS | POS, DEVICE, SSE | 1 | Pangkas ke-2: tiket cetak saja; tiket `late_sync` dari order offline |
| 8 | MOD_TABLE_QR | POS, `apps/order`, `receipt_counter` | 1 | Pangkas ke-1; status KDS lewat event core; bayar online menunggu Midtrans |
| 9 | Midtrans (CORE_POS) | POS | 1b | Kredensial per outlet terenkripsi; idempotensi webhook |
| 10 | MOD_INVENTORY | CATALOG | 2 | Facade `Inventory.receiveStock(tx)` untuk PROCUREMENT |
| 11 | MOD_CRM | POS (facade `applyDiscount`, `attachCustomer`) | 2 | Persetujuan UU PDP; promo dilepas saat void |
| 12 | MOD_PROCUREMENT | → INVENTORY | 2 | Tulis stok lewat `receiveStock(tx)`; mendengar `StockLow` |
| 13 | MOD_ACCOUNTING | → POS, INVENTORY; ⇢ PROCUREMENT | 3 | Mendengar `StockAdjusted` dan event PROCUREMENT bila aktif |
| 14 | MOD_DELIVERY | POS, CATALOG | 3 | Kandidat service terpisah pertama (ARCH §9) |

## 2b. Hitungan Fase 1 & skenario go-live
Daftar story (G1 onboarding pilot, blok Fase 1, prioritas, peran, dependensi, status): **`docs/BACKLOG.md`**. Keputusan pangkas U1–U5
(ronde 2 supervisor + orchestrator) tercatat di isi story BACKLOG §B; urutan pangkas berikutnya tetap KEPUTUSAN §7: QR self-order →
KDS tiket saja → rekap harian. Seleksi fitur F1–F8 (FEATURES §7, supervisor r2): net +3 story (+2 sebelum go-live).

**Hitung ulang** (perkiraan PM per story ≤1 hari agen; label di BACKLOG):
| Blok Fase 1 | Sebelum → sesudah F1–F8 |
|---|---|
| Platform lanjutan (refresh, relay `seq` ×2, SSE, ModuleGuard, audit) + PLATFORM-004 + buka kunci PIN (F1-IAM-1) + cek status user (F1-IAM-2) + job idempotensi (F1-PLT-7) | 7 → 10 |
| G1 onboarding (G1-1..7, G1-5b, G1-9, G1-10 ×2, G1-11; G1-8 = AC) | 10 → 12 |
| CATALOG (modifier ×2, stok habis; jalur tulis harga outlet ditunda, F4) | 4 → 3 |
| POS (modifier di keranjang, diskon, open bill ×2, QRIS statis/EDC, void, refund) + CASL outlet | 8 |
| SHIFT (kas masuk/keluar, tutup shift + `ShiftTenderPort` ×2) | 3 |
| Offline (snapshot Dexie, antrean + sinkron ×2, buka shift/PIN offline, cetak lokal) | 5 |
| REPORT ×2 (+ ekspor CSV selama pilot) · KDS layar ×2 + tiket · TABLE_QR ±6 | 2 → 3 · 3 · 6 |
| **Total** (48 + 4 − 1 + 2; di luar 9 story E1) | **48 → 53 (52 sebelum go-live)** |

Rumus: Fase 1 mulai mg 3, +0,5 mg libur akhir tahun, +1 mg kesiapan pilot (uji perangkat, SIT + regresi, latihan restore) → selesai mg
⌈2 + N/kapasitas + 1,5⌉; go-live = selesai + ≤1 mg. Kapasitas efektif ±5–7 story/mg (first-pass S0 14%, siklus 2,3) sampai kalibrasi 8 Des.
| Skenario | Story (sebelum go-live) | Fase 1 + kesiapan selesai | Go-live |
|---|---|---|---|
| Tanpa pangkas lanjutan | 53 (52) | mg 11–14 | mg 12–15 (Ramadan; mg 15 = pekan Lebaran ±10 Mar, tidak layak → ±mg 16) |
| Pangkas ke-1 QR (−6, diputuskan gerbang mg 4) | 47 (46) | mg 10–13 | mg 11–14 (Ramadan) |
| QR + KDS dipangkas penuh | 44 (43) | mg 10–12 | mg 11–13; mg 10 (sebelum Ramadan) hanya bila ≥7,5/mg |
| Setelah Lebaran | 53 (52, tanpa pangkas) | mg 14 + cadangan | ±mg 16 (pertengahan Mar) |
| Bila kalibrasi 8 Des membuktikan ≥10 Done/mg | 52 · 46 (pangkas QR) | mg 9 · mg 8 | mg 9–10 · mg 9 (sebelum Ramadan, tanpa pangkas KDS) |
Velocity E1 (2–4 Des): 7 story approved/review dalam 3 hari, 0 Done (CI, integrasi, uji QA, limit akun). Kesimpulan: go-live ≤25 Jan
(mg 8) tidak realistis; sebelum Ramadan (≤ mg 10) hanya bila QR + KDS dipangkas penuh dan kapasitas ≥7,5/mg, atau kalibrasi ≥10/mg.
Keputusan pangkas di gerbang scope mg 4 (28 Des) dengan velocity nyata (§4).
**Kriteria pilot bila KDS dipangkas penuh:** kafe pilot harus sanggup menjalankan dapur/bar tanpa tiket, mis. barista membaca layar
POS atau pesanan disampaikan lisan. Ini diperiksa saat memilih kafe pilot.

## 3. Keputusan fondasi (mahal diubah)
| Keputusan | Isi | Status | Tindak lanjut |
|---|---|---|---|
| Tenancy/RLS | RLS + FORCE, `withTenant`, role `migrator/app/sys_relay` | Diputuskan (KEP §5, ARCH §4, ADR-001) | `sys_relay` hanya SELECT + UPDATE `seq`/`published_at` di outbox; allowlist `platform.account` dengan pagar pengganti (tanpa GRANT tulis/SELECT), schema `drizzle`/`pgboss` dikecualikan → BA di PLATFORM-001 |
| Tipe uang | `Rupiah` bigint, pajak per nota, `UnitCost` numeric(18,4) | Diputuskan (K7) | `RUPIAH_MAX = 999_999_999_999n` hanya di `packages/contracts/src/common/rupiah.ts`; di-merge (0df19ed) |
| Kontrak/codec | Zod v4 di `packages/contracts`, codec number ↔ bigint, versi event (ADR-001 §9) | Diputuskan sebagian | ADR evolusi kontrak ditunda (§6) |
| Model offline | Order + tunai, buka shift, PIN, cetak lokal; UUIDv7; server tidak menolak order lunas | Diputuskan (ARCH §7, §7b) | ADR offline + cetak ditunda (§6) |
| Cetak (K6) | Fungsi murni di contracts → `PrinterAdapter`; online `print_job` + routing + SSE; offline cetak langsung, sinkron `origin=offline_local` + `late_sync` | Diputuskan (ARCH §7b, KEP §3) | Uji di perangkat: BT "Hubungkan" setelah reload, USB-OTG, AirPrint LAN |
| Identitas/perangkat | Akun global + membership, token perangkat `kid`/`ver`, pairing sekali pakai | Diputuskan (ARCH §4, CORE_IAM-001) | Masa berlaku & rotasi token perangkat cukup di story pairing |
| Fungsi lintas tenant | `SECURITY DEFINER` milik `sys_fn` (NOLOGIN, NOBYPASSRLS, policy sempit per tabel); `search_path` terkunci, `REVOKE … FROM PUBLIC`, audit, rate-limit | Diputuskan (ADR-002 + Adendum 1: tolak lewat nilai kembali, rate-limit dari `audit_log`, urutan ALTER OWNER) | Role `sys_fn` di bootstrap (devops); PLATFORM-004 + story pairing (BA) |
| Operasi admin Seduhin | CLI di server; CLI = sumber `TenantContext` ketiga lewat factory `platform/provisioning`; tenant yang sudah ada dicari server dari `--tenant-code`, wajib `--note`, audit `platform-cli` | Diputuskan (ADR-002 Adendum 1 + 2) | UI admin baru bila >10 tenant atau ada operator kedua |
| Outbox/event | DAG berakar di core, tulis lintas modul lewat facade `tx`, relay tunggal + `seq`, job hanya id, `seq` + `boss.send({ db })` dalam satu transaksi | Diputuskan (ADR-001) | Test matrix di contracts, termasuk tepi antar-core (BE) |
| Waktu & hari usaha | UTC, zona per outlet, `business_day` hanya server | Diputuskan (ERD, CORE_SHIFT-001) | — |
| Portabilitas DB | Kode sama di rumah/VPS/AWS | Diputuskan tanpa ADR | DoD devops (METODE): migrasi sebagai `migrator`, ekstensi trusted RDS saja, tanpa `ALTER SYSTEM`/`CREATE ROLE` |
| Hosting S0 | Quick tunnel satu origin hanya S0/E1 | Diputuskan (KEP §6) | Beli domain sebelum story SSE/offline/pairing pertama: **menunggu pemilik** |

## 4. Risiko jangka panjang
| Risiko | Dampak | Mitigasi |
|---|---|---|
| Review pemilik ±1 jam/hari jadi leher botol; first-pass S0 0% | Pilot mundur > mg 10 | Story kecil, sampel UI dulu, gerbang scope mg 4, urutan pangkas yang sudah disetujui |
| Proyeksi go-live realistis mg 11–15, jatuh di Ramadan (±8 Feb–9 Mar 2027) | Kafe enggan ganti POS di musim ramai; staf mudik | Diputuskan di gerbang scope mg 4 dengan velocity nyata: ≤ mg 10 dengan QR + KDS dipangkas penuh (≥7,5/mg), atau setelah Lebaran (±mg 16); ≤25 Jan tidak realistis (§2b) |
| Server rumah/ISP mati | Order tunai tetap jalan; KDS/QR/cetak lewat server berhenti | Cetak lokal offline (K6); iPad tanpa AirPrint tidak mencetak; kafe diberi tahu tanpa SLA; backup + uji restore |
| Web Bluetooth tidak menyambung ulang otomatis | Print Station diam setelah reload | 1 ketukan "Hubungkan" di SOP outlet atau USB-OTG; diuji di perangkat sebelum pilot |
| Domain belum dibeli saat story SSE/offline/pairing | Sprint 2+ tertahan | Pemilik memutuskan waktu beli (Rp9.900) sebelum mg 3 |
| Kebocoran tenant | Fatal bagi kepercayaan | Test katalog RLS otomatis, E3, aturan berhenti seketika (METODE) |
| Safari iPad menghapus storage | Antrean offline hilang | Wajib Home Screen + `storage.persist()`, cek di onboarding |
| Aggregator & legal (badan usaha, PSE, PDP, retensi 10 th) | DELIVERY/CRM tertahan | Delivery input manual dulu; NIB/PSE sebelum klien berbayar |
| Migrasi VPS → AWS | Downtime, beda hak superuser RDS | Latihan migrasi di staging; migrasi tanpa superuser di DoD |

## 5. Pemeriksaan konsistensi state
| # | Kontradiksi | Status | Sisa tindakan | Pemilik |
|---|---|---|---|---|
| K1 | Infra dirujuk ke KEPUTUSAN §4, bukan §6 | Tertutup (184df9c) | — | — |
| K2 | `docs/architecture/` tidak ada di definisi agen PM | Tertutup (b8e835c) | — | — |
| K3 | Fase 1 tanpa CORE_DEVICE | Tertutup (KEP §2) | — | PM |
| K4 | Offline "tunai saja" vs buka shift & PIN offline | Tertutup (KEP §5) | — | PM |
| K5 | Event mod→mod vs katalog event BP | Selesai (ADR-001, ARCH §2, README/BP oleh BA) | Test matrix (BE) | BE |
| K6 | Cetak hanya lewat server vs cetak langsung offline | Selesai (ARCH §7b, KEP §3, ERD/BP oleh BA) | — | — |
| K7 | Dua `RUPIAH_MAX` | Tertutup (823c23b, merge 0df19ed) | — | — |
| K8 | E1 tertulis 5 story | Tertutup (SPRINT-00 #6 = 9 story + urutan) | — | PM |
| K9 | Story E1 `Status: Review` padahal 258afd2 "approve" | Hampir tutup: 8/9 Approved | PLATFORM-001 sedang direvisi (ikut: AC1 `sys_relay` "tanpa GRANT ke tabel lain" → schema modul/bisnis + INSERT `pgboss`; katalog fungsi `sys_fn`) | BA |
| K10 | LOG tertinggal 4 commit | Tertutup (LOG) | — | PM |
| K11 | Allowlist RLS tanpa `platform.account` | Selesai (PLATFORM-001 AC1) | — | — |
| K12 | Kursor SSE UUIDv7 ≠ urutan commit | Selesai (ADR-001, ARCH §5/§7, ERD oleh BA) | — | — |
| K13 | Paragraf menyela tabel Pembagian tugas | Sebagian (CATALOG-001 beres) | `CORE_POS-002.md:54` | BA |
| K14 | POS offline di CLAUDE tanpa buka shift, PIN, cetak lokal | Tertutup (184df9c) | — | — |
| K15 | Nama codec bertanda: `SignedRupiahSchema` vs `RupiahSigned` | Tertutup: codec bernama `RupiahCodec` / `SignedRupiahCodec` | Story memakai nama ini | BA |
| K16 | Siklus SHIFT↔POS di BP-03 (S3 core-pos → core-shift, padahal POS butuh SHIFT) | Terbuka (baru) | Port `ShiftTenderPort` milik core-shift, diimplementasi core-pos; tepi antar-core masuk test matrix | BA, BE |
| K17 | CLAUDE "Tenant context hanya dari token / payload job" vs CLI = sumber ketiga (ADR-002 Adendum 1) | Tertutup (`CLAUDE.md:124–125`, ARCH §4: tiga sumber produksi + `forSeed()`) | — | — |
| K18 | Onboarding pilot belum punya story selain PLATFORM-004 (G1) | Terbuka | BA menulis story G1 (`BACKLOG.md` §B) sesuai U1–U5 + F1–F8 | BA |
| K19 | `docs/BACKLOG.md` belum ada; tabel G1 + "Dampak ke roadmap" (salinan kedua di FEATURES) + klaim harga outlet butuh migrasi sebelum outlet ke-2 | Tertutup (BACKLOG dibuat, FEATURES tinggal tautan; `outlet_price.price` sudah nullable, tanpa migrasi) | — | — |
| K20 | ARCH §7b/KEP §3: iPad AirPrint seolah bisa jadi host job server; diagram §2 tanpa tepi core-shift → core-device | Tertutup (ARCH §2/§7b, KEP §3; Safari memblokir `window.print()` tanpa gestur) | — | — |

## 6. ADR tertunda (pemicu)
| ADR | Pemicu | Cakupan |
|---|---|---|
| Offline + cetak | Sebelum story offline/cetak pertama | Snapshot `version`, antrean, cetak lokal, `late_sync` |
| Evolusi kontrak | Sebelum antrean offline atau pilot | PWA lama vs API baru, bentuk galat bersama |
| Token perangkat | Tidak perlu ADR; ditulis di story pairing | Masa berlaku, rotasi, keyring |

ADR berlaku: ADR-001 (outbox, relay & aturan event), ADR-002 (fungsi `SECURITY DEFINER` milik `sys_fn`).
