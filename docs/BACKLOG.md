# Backlog — Seduhin (Fase 1 sampai pilot)
_2026-12-04, status 2026-12-08 · project-manager · sumber: ROADMAP §1–§2b (hitungan & skenario), FEATURES F1–F8 (putusan supervisor r2), KEPUTUSAN §2/§7,
ADR-002 Adendum 2–3, ADR-003 Amandemen 1. Status E1 & sprint berjalan: `plan/SPRINT-00.md` + Gantt. Label `G1-x`/`F1-…` = label rencana; ID final
`<MODUL>-<nomor>` ditetapkan BA saat story ditulis (kolom Story)._

**Prioritas:** P0 = Sprint 0/E1 · P1 = wajib sebelum go-live pilot · P2 = Fase 1, kandidat pangkas (urutan KEPUTUSAN §7: QR → KDS
tiket saja → rekap harian) · P3 = dikerjakan selama pilot. **Peran:** BE backend, FE frontend, DO devops. Story ≤1 hari agen.

## A. Sprint 0 (E1, 9 story, P0)
PLATFORM-001/002/003, CORE_IAM-001, CORE_CATALOG-001, CORE_SHIFT-001, CORE_POS-001/002/003 — status di `plan/SPRINT-00.md`.

## B. Onboarding pilot (G1): wajib sebelum kafe pertama masuk (P1; semua butuh lapisan platform + E1)
| Label | Story | Judul · isi minimum | Modul | BP/BR | Peran | Dependensi | Status |
|---|---|---|---|---|---|---|---|
| G1-0 | PLATFORM-004 | Provisioning tenant (CLI) · ADR-002 + Adendum 1 | platform, IAM | BP-01.S1 | BE, DO | E1 | Done (PR #4, 4 Des) |
| G1-1 | CORE_IAM-004 | Buat outlet (CLI) · kuota, status `setup`, `OutletCreated` | CORE_IAM | BP-01.S2, BR-01-2 | BE | G1-0, PLATFORM-006/011, ADR-002 Ad. 3 | Approved (#17); implementasi berjalan; Ready penuh saat Ad. 3 merge |
| G1-2a | CORE_IAM-005 | Login backoffice, pilih tenant, kunci akun, sesi backoffice · fungsi `sys_fn` + `forLogin(AuthenticatedAccount)`, challenge + `loginTicket` sekali pakai, respons gagal seragam 401 `LOGIN_FAILED` tanpa 423, tiket per tenant (ADR-002 Ad. 3 r2 B4–B8 + Am. 1) | CORE_IAM, platform | BP-01.S5, BR-01-9 | BE, FE, DO | G1-0, PLATFORM-005 (BE Done #27), CORE_IAM-003 (Done), ADR-002 Ad. 3 r2 | Draft (PR #26) |
| G1-2b | CORE_IAM-006 | Ganti kata sandi wajib + sukarela, kebijakan sandi (NIST) · dipecah dari G1-2 (8 Des, +1) | CORE_IAM, platform | BP-01.S1/S5, BR-01-9 | BE, FE | G1-2a | Ready |
| G1-3 | — | Pairing perangkat · fungsi `sys_fn`, token perangkat; AC: `CoreIam.recordPosDevicePaired` (U3) | CORE_DEVICE | BP-01.S6 | BE, FE | G1-1, G1-2a, domain | Belum ditulis |
| G1-4 | CORE_POS-004 | Setelan default outlet: handler `OutletCreated` idempoten di core-pos (pajak; seed metode bayar `code`: `cash`/`qris_static`/`edc` aktif, ojol nonaktif, F7) dan core-shift | CORE_POS, CORE_SHIFT | BP-01.S3/S7, BR-01-7 | BE | G1-1, F1-PLT-2/3, F1-PLT-5 | Approved (#17) |
| G1-5a | CORE_IAM-010 | Pola izin per outlet untuk backoffice: outlet target eksplisit per request (bukan dari token), `@RequiresPermission` dicek atas peran user di outlet itu; sampai merge, route backoffice berizin 403 fail-closed + test CI pemindai metadata route (ADR-002 Ad. 3 Am. 1 butir 4). **Prasyarat endpoint backoffice berizin pertama** (G1-5/5b/5c/5d, G1-6, G1-7, `autoPrint` G1-10) · + izin baca `iam.outlet.settings.view` (Owner & Manager) untuk GET halaman setelan outlet (putusan 9 Des) | CORE_IAM, platform | BR-01-3/6 | BE, FE | G1-2a, F1-IAM-1 (registry izin) | Belum ditulis (+1, 8 Des) |
| G1-5 | CORE_POS-005 | Form setelan pajak outlet, satu form semua field `outlet_tax_settings` (U4) · audit, berlaku order baru; tulis `pos.tax_settings_history` dalam transaksi PUT (ADR-003 Am. 1) · kerangka halaman setelan | CORE_POS | BP-01.S3, BR-01-7 | BE, FE | G1-2a, G1-4, G1-5a | Ready |
| G1-5b | CORE_POS-006 | Setelan metode bayar outlet (aktif, `requiresReference`, label; `cash` selalu aktif) · bagian di halaman G1-5. **G1-5b dipecah 8 Des per modul pemilik (METODE Prinsip 4), +2;** `auto_print` pindah ke G1-10; tertinggal → turun ke CLI | CORE_POS | BR-01-8, BR-04-7 | BE, FE | G1-4, G1-5, G1-5a | Ready |
| G1-5c | CORE_IAM-009 | Profil outlet & teks struk, `day_cutoff_next` + `outletClock(at)` (izin `iam.outlet.manage`, Owner) | CORE_IAM | BP-01.S3, BR-09-1/2 | BE, FE | G1-5, G1-5a, F1-IAM-1 (registry izin) | Ready |
| G1-5d | CORE_SHIFT-002 | Setelan shift & kas (kas awal default, toleransi, batas kas keluar, hitung buta, jeda tutup hari; izin `shift.settings.manage`, Owner saja; Manager lewat G1-11) | CORE_SHIFT | BR-03-3/5/6/7 | BE, FE | G1-5, G1-5a, CORE_SHIFT-001 | Ready |
| G1-6 | CORE_IAM-007 | Staf + 5 peran bawaan BR-01-6 + PIN (U2) · editor peran ditunda | CORE_IAM | BP-01.S5, BR-01-2/6 | BE, FE | G1-2a, G1-5a, F1-IAM-1/2 | Ready |
| G1-7 | CORE_CATALOG-002 | Katalog CSV ekspor → edit → impor, upsert per `sku`, tanpa hapus (U1) · + kolom modifier/`is_default` (F3); ubah harga teraudit | CORE_CATALOG | BP-02.S1–S3 | BE, FE (PR kecil: unduh/unggah/pratinjau) | G1-2a, G1-5a, F1-CAT-1 (CORE_CATALOG-003) | Ready (menunggu CORE_CATALOG-003 #62) |
| G1-8 | — | `setup` → `active` = AC di G1-3/G1-6 (≥1 perangkat POS + ≥1 kasir), bukan story | CORE_IAM | BR-01-2 | — | G1-3, G1-6 | AC |
| G1-9 | CORE_IAM-008 | Reset kata sandi oleh operator (CLI) · `--tenant-code`, `--note`, advisory lock, audit; sekaligus membuka kunci login (pemulihan DoS kunci Owner, ADR-002 Ad. 3 B8) | platform, IAM | ADR-002 Ad. 2 | BE, DO (runbook) | G1-1, G1-2a/2b (merge sesudah G1-2b BE) | Ready |
| G1-10 ×2 | — | Cetak struk saja (U5): `PrinterAdapter`, `print_job`, facade `enqueuePrint`, `auto_print` + endpoint/bagian setelan `autoPrint` per rute (dari POS-006, izin `device.print.manage`) (F2; iPad = tombol Cetak). **AC:** di iPad nyata (Safari, Home Screen) ketukan "Cetak" memanggil `window.print()` sinkron di handler ketukan (tanpa `await` sebelumnya) dan dialog AirPrint muncul tanpa diblokir (KEPUTUSAN §3) | CORE_DEVICE | BP-04, BR-04-15 | FE, BE | G1-3, F1-PLT-4 | Belum ditulis |
| G1-11 | C4: PLATFORM-010 · C3: — | CLI operator: izin & batas diskon per peran (C3) + aktif/nonaktif modul per outlet (C4: cek matrix, `OutletModuleEnabled/Disabled`, audit); satu branch dengan F1-PLT-5 | platform, CORE_IAM | BR-01-3/6, ADR-002 Ad. 2 | BE | G1-1, G1-6, F1-PLT-5 | C4 Approved (#17) · C3 belum ditulis |

## C. Fase 1 lainnya
| Label | Blok · isi | Story | Prio | Peran | Dependensi | Status |
|---|---|---|---|---|---|---|
| F1-PLT-1..6 | PLATFORM-005 (refresh), 006/007 (relay, worker), 008 (SSE), 009 (ModuleGuard), 011 (audit) · Platform: refresh token, relay outbox `seq` ×2, SSE, ModuleGuard (`@RequiresModule`, cache, F1-PLT-5), audit. **AC F1-PLT-5:** matrix modul (tepi butuh aktif/mendengar + tepi inti, ARCH §2) + katalog event di `packages/contracts`, dengan test yang gagal bila ada siklus atau pemancar→pendengar tanpa tepi; **harus selesai sebelum pendengar event pertama (G1-4)**, tindak lanjut ADR-001 §3 | 6 | P1 | BE, DO | E1 | Done: 006 (#21), 011 (#20) · 005 BE merged (#27), FE berjalan · 007 berjalan (role `sys_boss` #25 merged) · 008 berjalan · 009 Approved |
| F1-PLT-7 | Job pg-boss pembersihan rekaman idempotensi kedaluwarsa (worker `app`, hak `pgboss` sesuai ADR-001 Amandemen 1). **Tenant context (putusan orchestrator):** fungsi `sys_fn` `platform.purge_expired_idempotency(batch int)`: `search_path` terkunci, REVOKE PUBLIC, EXECUTE hanya ke role yang menjalankan job; isi hanya `DELETE … WHERE expires_at < now()` berbatas batch, mengembalikan jumlah baris, audit ringkas per run: **satu baris `platform.audit_log` per tenant yang tersentuh** (`tenant_id` = tenant pemilik rekaman yang dihapus, `outlet_id` NULL, `actor_label`=`job:purge-idempotency`, `action`=`idempotency.purge`, `after`={`deleted`: n, `run_id`}), ditulis fungsi yang sama dalam transaksi yang sama; tenant tanpa rekaman terhapus tidak diaudit, tidak pernah ada baris audit tanpa `tenant_id`; pemanggil dibatasi test sumber (pola MINT_ALLOWED). Fan-out per tenant ditolak: butuh enumerasi tenant lintas RLS (permukaan lebih luas) | 1 | P1 | BE | PLATFORM-003, F1-PLT-2/3 (relay/worker), penjadwal `sys_boss` ADR-001 Amandemen 1 butir 3 | Belum ditulis |
| F1-PLT-8 | Job pg-boss pembersihan `iam.auth_session` kedaluwarsa + `platform.account_login_grant` (ADR-002 Ad. 3 B5d). `app` tanpa DELETE → fungsi `sys_fn` + pola job pemeliharaan tanpa tenant yang ditetapkan PLATFORM-012 dan dipakai juga F1-PLT-7 (`search_path` terkunci, EXECUTE hanya role job, batch, audit ringkas per tenant untuk sesi; grant login tanpa tenant tidak diaudit). Retensi konstanta 30 hari setelah `family_expires_at`/`revoked_at` (≥ `auth.offline_pin_window_hours` + `device.retire_drain_hours`, ADR-003 #9/#11); grant dihapus 1 hari setelah `expires_at` | 1 · `PLATFORM-012` | P3 | BE | PLATFORM-007, PLATFORM-005, CORE_IAM-005 | Ready |
| F1-IAM-1 | Buka kunci PIN oleh Manager (`iam.pin.unlock`) + batas gagal PIN lanjutan (setelan `auth.pin_*`); syarat pilot review CORE_IAM-001 | 1 · `CORE_IAM-002` | P1 | BE, FE | CORE_IAM-001; **BE membawa registry izin (§D2 butir 2), merge sebelum PR lain yang menambah izin** | Ready (supervisor); BA mengamandemen (registry) |
| F1-IAM-2 | Cek status user per request (nonaktif/dicabut dari outlet) | 1 · `CORE_IAM-003` | P1 | BE, FE | CORE_IAM-001 | Done (BE #22, FE #28); uji balapan QA menyusul |
| F1-CAT-1 | CORE_CATALOG-003 — grup modifier: `min/max_select`, `is_default`, `max_qty_per_option` (add-on berulang), aturan BR-02-3 | 1 | P1 | BE, FE | CORE_CATALOG-001 | Ready (review supervisor) |
| F1-CAT-2 | CORE_CATALOG-004 — modifier di `GET /pos/catalog`, validasi bersama + `resolveModifiers`, galat `MODIFIER_SELECTION_INVALID` | 1 | P1 | BE, FE | F1-CAT-1 | Ready (review supervisor) |
| F1-CAT-3 | Stok habis. Harga per outlet ditunda (F4: jalur tulis saja; `outlet_price.price` tetap kolom nullable, tanpa migrasi) | 1 | P1 | BE, FE | CORE_CATALOG-001 | Belum ditulis |
| F1-POS-1..8 | Modifier di keranjang, diskon, open bill ×2, QRIS statis/EDC (+ nominal cepat F8), void, refund penuh, CASL outlet | 8 | P1 | BE, FE | F1-CAT-1/2, G1-6 | Belum ditulis |
| F1-SH-1..3 | Kas masuk/keluar, tutup shift ×2 + `ShiftTenderPort` + laporan shift via `enqueuePrint` | 3 | P1 | BE, FE | CORE_SHIFT-001, G1-10 | Belum ditulis |
| F1-OFF-1..5 | Snapshot Dexie, antrean + sinkron ×2, buka shift/PIN offline, cetak lokal. **AC (tindak lanjut CORE_IAM-003 out-of-scope):** antrean order offline dari staf yang kemudian dinonaktifkan tidak macet di 401 dan tidak hilang; ditandai untuk review manager | 5 | P1 | FE, BE | ADR offline + cetak, G1-10 | Belum ditulis |
| F1-REP-1..2 | Dasbor hari ini + rekap per tanggal & daftar nota (B2–B3) | 2 | P2 (pangkas ke-3) | BE, FE | F1-POS, F1-SH | Belum ditulis |
| F1-REP-3 | Ekspor CSV rentang tanggal (B4, bahan SPTPD) · **tenggat: sebelum akhir bulan kalender pertama pilot** | 1 | P3 | BE, FE | F1-REP-1/2 | Belum ditulis |
| F1-KDS-1..3 | Layar ×2 (bump 1 ketuk, F1) + tiket cetak | 3 | P2 (pangkas ke-2) | BE, FE | F1-PLT-4, G1-10, F1-PLT-5 | Belum ditulis |
| F1-QR-1..6 | QR self-order + tombol "Siap" kasir (P23) | 6 | P2 (pangkas ke-1) | BE, FE | F1-POS, F1-PLT-5 | Belum ditulis; Gantt: cut |

**Perbaikan kecil di luar hitungan:** bug BR-04-16 — `applyCashRounding` (`packages/contracts/src/pos/pricing/compute.ts:153`) menghasilkan payable 0 → `payment_money_ck` gagal → 500. Diperbaiki dalam scope CORE_POS-001 · BE (sesi utama) · P0.

**Dasar hitung (sama dengan ROADMAP §2b):** angka utama = **sebelum go-live**; dalam kurung = total Fase 1 (+ F1-REP-3 dan F1-PLT-8 selama pilot).
Story dihitung Done bila BE dan FE (bila ada) sudah merge. Semua di luar 9 story E1.

| Ukuran | Tanpa pangkas | Pangkas QR (−6) | QR + KDS tiket saja (−2) |
|---|---|---|---|
| Hitungan Fase 1 = G1-0 (1) + G1 lain (16) + C (41) | 56 (58) | 50 (52) | 48 (50) |
| Sisa per 8 Des (Done: PLATFORM-004/006/011, CORE_IAM-003; PLATFORM-005 baru BE) | **52 (54)** | **46 (48)** | 44 (46) |

Perubahan 8 Des: G1-2 dipecah (+1), G1-5b dipecah per modul (+2), F1-PLT-8 (+1, selama pilot), G1-5a izin backoffice per outlet (+1, ADR-002 Ad. 3 Am. 1). Gerbang scope minggu 4 (28 Des). Kalibrasi:
`plan/EVAL-SPRINT-00.md`; skenario go-live: ROADMAP §2b.

## D. Urutan & paralel
G1-11 setelah G1-0 (pola CLI + `sys_fn` sama), paralel dengan G1-9 · G1-5b/5c/5d setelah G1-5 (kerangka halaman; 5b juga setelah G1-4) · F1-IAM-1 (CORE_IAM-002) merge sebelum G1-5c/G1-6 (registry izin, kolom PIN) · F1-IAM-2 Done · G1-5a sebelum endpoint backoffice berizin pertama (G1-5) ·
F1-PLT-5 sebelum G1-4 · F1-PLT-7 setelah F1-PLT-2/3 · F1-PLT-7/8 berbagi `runMaintenanceJob` (PLATFORM-012; yang merge lebih dulu membangunnya) ·
F1-CAT-1/2 (F3) sebelum G1-7 · F1-PLT-5 + G1-11 satu branch (guard tanpa jalur aktivasi tak bisa diuji) · kontrak Zod disepakati
sebelum FE mulai (MSW). **Blok berisiko lebih awal (mg 2–4):** ADR offline + cetak → ≥1 story offline/SSE/cetak Done sebelum gerbang scope 28 Des (SSE/pairing setelah domain). Target ketuk diukur Playwright Chromium + WebKit, lalu dikonfirmasi di tablet Android dan iPad nyata.

## D2. Urutan merge gelombang 2 (putusan PM 8 Des, r2 setelah review supervisor PR #26)
1. **Dokumen dulu:** PR #26 (story + ADR-002 Adendum 3 r2 + ADR-003 Amandemen 1) merge → CORE_IAM-004 (PR #29, rebase) dan CORE_IAM-005 Ready.
2. **Izin bawaan = registry per modul pemilik** (usulan supervisor, diterima PM; **menggantikan aturan `sinceVersion`**). Setiap modul, core maupun
   opsional, mendaftarkan izin bawaannya ke registry core-iam lewat provider DI `MODULE_DEFAULT_PERMISSIONS` (sudah ada untuk modul opsional;
   arah modul → core-iam, sesuai DAG). `default-roles.ts` hanya memuat peran + izin milik core-iam; provisioning/seed memakai daftar registry yang sama.
   Sinkron idempoten per (peran, izin) lewat buku `iam.role_default_grant` (unik tenant+peran+izin, append-only): izin bawaan yang belum pernah
   diterapkan ditambah; izin yang sengaja dicabut tidak kembali karena barisnya tetap ada. `sinceVersion` dan `role.defaults_version` dihapus;
   migrasi mengisi buku dari izin yang sudah tercakup versi lama. Dibangun di **CORE_IAM-002 BE** (belum dimulai; BA mengamandemen story + ERD);
   bila PR >±400 baris, registry jadi PR BE tersendiri sebelum CORE_IAM-002.
   _Alasan:_ nomor versi global memaksa PR lintas modul merge berurutan dan mengedit satu file core-iam (konflik, rebase berantai).
   _Alternatif ditolak:_ `sinceVersion` per modul (tetap butuh kolom versi per peran+modul dan urutan merge per modul). Lintas modul → disahkan
   orchestrator saat merge PR #26. Akibat: PR penambah izin tidak lagi diurutkan menurut nomor; cukup CORE_IAM-002 BE merge lebih dulu.
3. **BE (seri per area file):** PLATFORM-005 BE Done (#27) · CORE_IAM-003 Done (#22, #28) → IAM-005 → IAM-006 → IAM-008 (`platform/account` +
   migrasi fungsi, seri) · core-iam seri: IAM-002 → IAM-007 → IAM-009 (IAM-007 juga setelah IAM-005) · paralel modul lain: POS-005 setelah
   CORE_POS-004, lalu POS-006 · SHIFT-002 setelah CORE_SHIFT-001 · `autoPrint` di G1-10 · CATALOG-002 setelah F1-CAT-1 (CORE_CATALOG-003) · F1-PLT-8 terakhir (P3).
   Prasyarat IAM-007/009, POS-005/006, SHIFT-002, CATALOG-002: CORE_IAM-010 merge. PR penambah izin (IAM-007, IAM-009, POS-005, SHIFT-002,
   CATALOG-002) diserialkan di `apps/api/src/permission-registry.test.ts` + `packages/contracts/src/iam/permission.ts` (review DoR 9 Des, G2).
4. **FE (seri untuk PR yang menyentuh `routes/backoffice/`):** IAM-005 → IAM-006 → IAM-007 → POS-005 (kerangka halaman setelan + registry
   bagian `features/outlet-settings/sections/`) → CATALOG-002; POS-006, IAM-009, SHIFT-002 FE hanya menambah berkas bagian, jadi paralel
   sesudah POS-005 FE; tiap PR FE mulai dari kontrak Zod PR BE yang sudah merge (MSW).
5. **Gerbang (8 Des, diterima supervisor/orchestrator):** PLATFORM-010 dan G1-4 tidak di-merge sebelum AC4 PLATFORM-009
   (event modul nonaktif → `skipped_module_inactive`; startup gagal bila handler tanpa modul terdaftar) selesai.
6. **Tindak lanjut kecil (8 Des):** FE PLATFORM-008 — e2e tab hidden/visible (AC5) + titik status saat realtime terputus · BE — tangani
   event `error` pool pg (57P01 saat container ditutup) di harness integrasi agar CI tidak flaky.

## E. Ditunda pasca-pilot (pagar scope, +0; FEATURES kelas N)
Jalur tulis harga per outlet, refund parsial, split tender, buka laci tanpa transaksi, kalkulator per pecahan, tombol Tutup Hari manual
(job BR-09-2 tetap), editor peran, UI CRUD katalog, toggle modul di backoffice, Midtrans (Tahap 3), modul Fase 2–3.

| Celah (Nanti, +0) | Pemicu | Pemilik story | Jalur sementara |
|---|---|---|---|
| Retensi `platform.processed_event` (pembersihan berkala, pola job F1-PLT-7/8) — **Fase 2** | Volume event bertambah setelah modul Fase 2 aktif | BA tulis · BE (`platform/outbox`) | Tabel tumbuh; aman untuk volume pilot |
| Penegakan hanya-baca tenant `suspended` (BR-01-13): guard tulis umum + blokir shift/hari baru | Sebelum siklus tagihan pertama klien berbayar (digabung C5 status langganan) | BA tulis · BE (`platform/auth` guard) | Fase 1 tak ada jalur set `suspended` selain operator; IAM-004 menolak tenant `suspended` |
| Undang akun backoffice Manager (email → sandi sementara, wajib ganti) | Kafe pilot meminta Manager masuk backoffice | BA tulis · BE (CLI operator `account:link`, pola CORE_IAM-008, ≤0,5 hari) | Pilot 1 outlet: backoffice oleh Owner; Manager memakai PIN di POS |
