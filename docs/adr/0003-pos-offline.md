# ADR-003 — POS offline: snapshot, antrean, sinkron, PWA
_2026-12-05, revisi r3 (review supervisor PR #16) · Status: **Diterima** 2026-12-06 (project-manager, disetujui orchestrator; syarat di bawah); Amandemen 1 (8 Des) di bawah · Terkait: ARCHITECTURE §7/§7b, KEPUTUSAN §3/§5,
ERD §3–§5 (`catalog_version`, `pos.order.flags`, `device.*`), BR-03-8/11/12, BR-04-9..12, BR-05-10, CORE_IAM-001/002/003, CORE_POS-002,
PLATFORM-003, SIT-00, ADR-004, METODE M5/M8_

## Konteks
- Server rumah dan internet kafe bisa mati (tanpa SLA), dan kasir harus tetap bisa menjual tunai. majoo dan Pawoon juga tetap menjual
  saat offline lalu mengirim data setelah online [1][2]. Square membatasi metode bayar saat offline, dan antrean hilang bila app dihapus [3].
- ARCH §7 sudah menetapkan aturan offline. ADR ini menetapkan **cara** menjalankannya, sebagai syarat M5.
- Fakta platform:
  - Safari/iOS tidak punya Background Sync [4], jadi sinkron hanya berjalan saat app terbuka.
  - App Home Screen di iOS punya storage terpisah dari Safari [5] dan tidak kena batas 7 hari ITP [6].
  - `persist()` dikabulkan WebKit secara heuristik, dan bisa bernilai `false` di tab Safari [7][8].
- E1 menyimpan token perangkat dan keranjang di Dexie. Nomor nota online dibuat server, dan server menghitung ulang harga
  (CORE_POS-002, Approved).

## Keputusan
| # | Topik | Keputusan |
|---|---|---|
| 1 | Pola tulis | **Local-first untuk order tunai POS**, online maupun offline. Order ditulis ke antrean Dexie dulu, baru dikirim. Non-tunai, open bill, dan void/refund tetap langsung online |
| 2 | Snapshot | Tabel Dexie `snapshot` per outlet berisi: menu, `outlet_tax_settings`+`version`, metode bayar, rute+printer, staf (id, nama, izin, `pinStatus`), data outlet, setelan `auth.*`, status shift terakhir perangkat, `lastReceiptSeq`, `serverTime`. Diambil lewat `GET /pos/snapshot` dengan `ETag`: saat login, tiap 5 mnt selama online, dan saat ada event katalog/setelan. Diganti secara atomik. **Server menyimpan riwayat** harga (core-catalog, per `catalog_version`) dan pajak (core-pos, per `tax.version`), ditulis saat versinya naik, supaya order dari versi lama bisa dihitung ulang (Amandemen 1) |
| 3 | Antrean | Tabel `outbox` FIFO, berisi `id` (UUIDv7 = `Idempotency-Key` = id entitas, termasuk `order.id`), `kind`, `v`, `payload`, `createdOffline`, `printedLocally[]` (ADR-004 #6), `status` (`draft`→`pending`→`sent`, atau `needs_attention`), `attempts`, `lastError`. Item tidak berubah lagi setelah `pending`. Item dihapus 7 hari setelah ack. Antrean tidak pernah dikosongkan otomatis; pairing ulang atau ganti outlet ditolak selama ada item yang belum `sent` |
| 4 | Pemulihan crash | Item `draft` dibuat saat nominal tunai diisi, sebelum ketukan "Bayar". Saat app dibuka dan masih ada `draft`, muncul dialog pemulihan yang memperlihatkan order lengkap: "Sudah dibayar?". **Ya** → `pending`. **Tidak** → dibuang, dengan item audit `pos.draft_discarded` (aktor = staf yang login, beserta alasan). Draft tidak pernah dibuang diam-diam |
| 5 | Nomor nota | Klien selalu mengusulkan `receiptSeq` = `lastReceiptSeq`+1, online maupun offline. Server menerima bila `last < seq ≤ last+1000` dan nomor belum dipakai, lalu `last_receipt_seq` = max. Bila bentrok atau di luar batas, server memakai urutan berikutnya + sufiks, flag `receipt_no_conflict`, dan menyimpan nomor klien |
| 6 | Harga (nilai resmi) | Harga dan total dari klien **bukan nilai resmi**. Server menghitung ulang dengan fungsi pricing murni dari riwayat snapshot versi yang dirujuk (atau versi kini bila versi itu tidak dikenal). Total klien hanya dipakai untuk mendeteksi selisih: bila berbeda, order tetap diterima dengan flag `price_mismatch` + audit, dan **kedua nilai disimpan**. Selisih kas ikut tampil di variance shift. Order lunas tidak pernah ditolak karena alasan bisnis (BR-04-11) |
| 7 | Sinkron | Satu pengirim per perangkat (Web Locks), FIFO, satu request in-flight. Pemicu: item baru, event `online`, `visibilitychange`, dan tiap 15 dtk selama ada `pending`. Status koneksi diambil dari hasil request atau `GET /health` (timeout 8 dtk). Galat jaringan/5xx/429 → backoff 1→60 dtk + jitter ±20%, mengikuti `Retry-After`. 401 → token baru. 2xx/replay → `sent`. 4xx non-bisnis (skema, `kind` tidak dikenal, konflik isi idempotensi) → `needs_attention`, item tetap disimpan dan dicoba ulang otomatis setelah versi app baru. Item yang lebih tua dari masa simpan idempotensi (30 hari) tetap diterima: server mengenali `order.id` (replay), dan order baru diberi flag `late_sync` |
| 8 | Hitungan & tutup shift | Perangkat melapor `pending_offline_count` (`draft`+`pending`) dan `attention_count` secara terpisah. Tutup shift (online) dimulai dengan membereskan `draft` di perangkat penutup lewat dialog pemulihan (#4); tombol tutup shift nonaktif selama masih ada `draft`. Lalu tutup shift menunggu `pending` = 0, yang terkuras dalam hitungan detik saat online. `needs_attention` > 0 **tidak menahan** tutup shift: daftar pengecualian (nota, nominal) tampil di laporan tutup shift, wajib disetujui pemegang `shift.variance.approve` dengan PIN, dan dicatat di audit `shift.close_with_exceptions`. Item itu masuk nanti dengan flag `shift_closed`, sehingga omzet tidak hilang dan shift tidak macet |
| 9 | Auth sinkron | Item dikirim dengan token PIN kasirnya bila masih ada (`POST /pos/orders`, semua guard). Bila tidak ada, token perangkat ditukar lewat `POST /auth/device-sync` menjadi JWT 15 mnt `scope=pos.sync`. Token ini hanya berlaku untuk `POST /pos/sync/{shift-open,order-cash,offline-log}`, yaitu jenis `shift.open`, `order.cash` (tunai lunas), dan `auth.offline_log`. Aksi lain (void, refund, tutup shift, open bill, setelan) tidak boleh lewat token ini. Setiap penukaran diaudit (`auth.device_sync_token`) dan dibatasi laju (setelan `auth.device_sync_max_per_hour`, default 30). Kasir harus anggota outlet, dan login PIN online-nya di perangkat itu (`auth_session`) harus tercatat dalam `auth.offline_pin_window_hours` sebelum `last_seen_at` perangkat sebelum sinkron (jam server). Bila tidak → flag `unverified_actor`. Kasir nonaktif/tanpa izin → flag `staff_inactive` (tidak macet di 401). |
| 10 | Token perangkat | JWT `{typ: device, tid, oid, did, ver}`, `exp` 90 hari. Token diterbitkan ulang (rotasi) saat login PIN online bila sisa umurnya < 60 hari; rotasi **tidak** menaikkan `token_version` (`ver` tetap), sehingga token lama tetap sah sampai `exp` dan antrean tidak macet. `ver` hanya naik saat dicabut "dicuri" (#11). Token kedaluwarsa → pairing ulang. Amandemen CORE_IAM-001 |
| 11 | Cabut perangkat | **Pensiun**: status `retiring` → hanya `/auth/device-sync` + `/pos/sync/*` yang diterima, sampai antrean kosong atau `device.retire_drain_hours` habis (default 72 j, dihitung dari `retiring_at` server), lalu `revoked`. Order diberi flag `device_revoked`. Siklus `active`→`retiring`→`revoked` = amandemen CORE_IAM-001. **Dicuri**: langsung `revoked` + `ver` naik, sehingga semua request termasuk sync ditolak 401 (CORE_IAM-001 AC3); antrean di perangkat dianggap hilang dan Manager mencatat kas manual. Selain itu, semua staf dengan `auth_session` di perangkat itu dalam jendela offline wajib reset PIN (`pin_reset_required`, audit) |
| 12 | Shift offline | Hanya boleh bila status terakhir di snapshot = tidak ada shift terbuka. Item `shift.open` (`opened_offline`) masuk antrean sebelum order shift itu. `business_day` tetap dibuat server (BR-03-11) |
| 13 | PIN offline | Setiap login PIN online yang sukses membuat verifier lokal: PBKDF2-SHA256 WebCrypto, salt 16 B, iterasi dikalibrasi ≤500 ms di tablet acuan (target 600k [9], minimum 100k). Verifier berlaku `auth.offline_pin_window_hours` (24 j) dan dihapus bila staf `blocked`, nonaktif, atau hilang dari snapshot. Lockout lokal memakai `auth.pin_*` (BR-03-12, CORE_IAM-002). Log offline diunggah ke audit `auth.pin_offline_*`. **PIN tidak disimpan**, termasuk di memori: begitu online, staf memasukkan PIN lagi untuk mendapat sesi online. Sinkron tidak menunggu langkah ini (#9) |
| 14 | Dilarang offline | QRIS/EDC, void/refund, tutup shift, dan open bill dinonaktifkan dengan alasan tertulis. Modifier dan diskon manual boleh bila datanya ada di snapshot; server menghitung ulang (#6) |
| 15 | Jam | Selisih jam dari `serverTime`/header `Date` disimpan. `client_created_at` hanya informasi; aturan waktu di server (jendela, retiring) memakai jam server |
| 16 | PWA | `vite-plugin-pwa` (Workbox `generateSW`, versi exact, disahkan devops): precache app shell, `navigateFallback` hanya `/pos*`, **tanpa cache `/api`** (sumber offline satu: Dexie). Manifest `scope`/`start_url` `/pos`, `standalone`. Service worker baru (mode `prompt`) dipasang saat `pending` = 0 dan keranjang kosong. `needs_attention` tidak menahan update, karena item tetap ada (uji migrasi Dexie) |
| 17 | iPad | Mode offline hanya aktif bila app berjalan standalone; di tab Safari muncul banner "Pasang ke Home Screen" dan order hanya online. Pairing dilakukan di dalam app Home Screen. App memanggil `persist()`; `persisted()`/`estimate()` tampil di halaman perangkat dan dicek saat onboarding |
| 18 | Versi kontrak | Setiap item membawa `v`. API sinkron menerima versi N dan N-1 sampai semua perangkat melapor `pending` = 0 di versi baru (`device.app_version`). Ini menutup ROADMAP §6 "evolusi kontrak" untuk antrean |
| 19 | CSP | Dipasang lewat `_headers` Cloudflare Pages: `default-src 'self'; script-src 'self' 'sha256-<tema>'; connect-src 'self' ${API_ORIGIN}; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'` + `require-trusted-types-for 'script'`. `API_ORIGIN` diisi saat build. Pada Quick Tunnel (satu origin, API di `/api`) cukup `'self'`, sehingga hostname dinamis tidak perlu didaftarkan |

## Alternatif ditolak
| Alternatif | Alasan |
|---|---|
| Online-first, antrean hanya saat offline | Ada dua jalur kode, dan order yang responsnya hilang jadi ambigu (nomor nota berubah, struk tercetak ganda) |
| Harga klien sebagai nilai resmi | Klien bisa menentukan harga; melanggar aturan "server menghitung ulang" (CORE_POS-002) |
| Cache respons API di service worker | State server punya dua salinan, token/PII ikut ter-cache, versinya tidak terkontrol |
| Background Sync API | Tidak tersedia di Safari/iOS [4] |
| Token perangkat di cookie HttpOnly | Butuh CSRF + CORS credentials dan mengubah auth E1, padahal verifier offline tetap disimpan lokal. Ditinjau ulang bila ada temuan pentest atau tenant >10 |
| Sinkron hanya dengan token PIN / hash argon2id dari server | Antrean staf nonaktif macet di 401; hash server bocor ke klien |

## Dampak jangka panjang
| Arah | Dampak |
|---|---|
| Fase 2–3 | `OrderPaid` dari order offline terbit saat sinkron. Stok terpotong terlambat (minus diberi flag), CRM hanya online, jurnal memakai tanggal hari usaha order |
| Multi-outlet | Perangkat terikat ke satu outlet; snapshot, antrean, dan riwayat snapshot per outlet |
| VPS → AWS | Tidak berubah selama origin `app.seduhin.biz.id` tetap. **IndexedDB terikat origin**: ganti domain = pairing dan antrean hilang, jadi kuras antrean dulu |
| App native | Antrean, payload, dan `PrinterAdapter` dipakai ulang |
| Setelan | Kandidat `pos.offline_enabled` per outlet (majoo punya "Mode Online" wajib [1]) ditunda pasca-pilot |

## Uji
| Lapis | Isi |
|---|---|
| Vitest + fake-indexeddb | Urutan antrean, backoff (jam palsu), dialog pemulihan `draft`, `needs_attention` bertahan setelah upgrade Dexie, verifier + lockout, penggantian snapshot |
| Testcontainers | Hitung ulang dari riwayat snapshot (kedua nilai tersimpan), replay > 30 hari, nota di luar batas, `unverified_actor`/`staff_inactive`, `retiring` vs `revoked`+`ver`, `pos.sync` ditolak di luar 3 endpoint, batas laju + audit penukaran token, tutup shift dengan pengecualian, isolasi tenant |
| Playwright Chromium + WebKit | `setOffline(true)` → jual → reload offline → online → terkirim tanpa ganda; tombol terlarang nonaktif. Respons dari service worker tidak terlihat oleh routing Playwright [10] |
| Perangkat nyata (M8) | Lewat Quick Tunnel (HTTPS, tanpa SSE, ≤200 request in-flight [11]): mode pesawat di tengah bayar, tutup paksa app saat `draft`, restart, iPad Home Screen + `persist()`, dua perangkat bentrok nota. Hostname berganti tiap run, jadi pasang dan pairing ulang |
| QA keamanan | XSS → IndexedDB (CSP), payload dimanipulasi (harga/versi palsu → flag), brute force PIN offline, token sinkron di luar scope, perangkat "dicuri" |

## Konsekuensi
- (+) Satu jalur tulis. Order lunas tidak hilang, tidak ganda, dan tidak macet. Nilai uang resmi selalu dihitung server.
- (−) **Risiko residual:** bila isi IndexedDB tersalin tanpa perangkat dicabut (XSS lolos CSP, akses fisik singkat), token perangkat
  dan verifier PIN 6 digit (yang bisa di-brute-force offline) ikut bocor. Diterima untuk Fase 1, dengan pembatas: CSP, jendela 24 j,
  kunci layar Android/iPad di SOP outlet, batas laju PIN di server (CORE_IAM-002), serta reset PIN saat dicabut "dicuri". Pengikatan
  token ke perangkat (WebCrypto non-extractable/DPoP) ditunda.
- (−) Perlu amandemen story oleh BA + review supervisor: **CORE_POS-002 (Approved)**: `order.id` = `Idempotency-Key`, `receiptSeq`
  dari klien, versi snapshot, total klien, `clientCreatedAt`. **CORE_IAM-001**: status perangkat `retiring` (+`retiring_at`), rotasi
  token dengan `ver` tetap (`token_version` tidak naik), `revoked` tetap 401 (AC3).
- Tindak lanjut: BE (`/pos/snapshot` + riwayat, `/auth/device-sync`, `/pos/sync/*`, `retiring`) · FE (Dexie v2, pengirim, pemulihan,
  PWA) · DevOps (`vite-plugin-pwa`, CSP `_headers`, runbook Quick Tunnel) · PM (ROADMAP §6, BACKLOG F1-OFF).

## Amandemen 1 — 2026-12-08 · riwayat versi per modul pemilik
_Status: **Diterima** 2026-12-08 (usulan supervisor, diterima project-manager, APPROVED supervisor pada review ulang PR #26, disahkan orchestrator saat merge PR #26)._
**Mengganti** kalimat riwayat snapshot di Keputusan #2 dan baris "core-catalog" di Permintaan ERD (r3: satu entitas `catalog.pos_snapshot`
berisi harga + salinan pajak, ditulis malas saat `GET /pos/snapshot`).

| Riwayat | Pemilik | Ditulis | Kunci |
|---|---|---|---|
| `catalog.price_snapshot` | core-catalog | Dalam transaksi yang menaikkan `catalog_version` (harga efektif outlet versi yang digantikan) | (outlet, `catalog_version`) |
| `pos.tax_settings_history` | core-pos | Dalam transaksi `PUT` setelan pajak yang menaikkan `outlet_tax_settings.version` (CORE_POS-005) | (outlet, `tax.version`) |

- Keduanya append-only (`app` tanpa UPDATE/DELETE), level outlet + RLS. Perubahan katalog level tenant = satu baris per outlet.
- **core-pos yang menggabungkan** saat menghitung ulang (#6): harga lewat facade `CoreCatalog.pricesAt(tx, outletId, catalogVersion)`, pajak
  dari tabel miliknya; versi tak dikenal → versi kini. `GET /pos/snapshot` hanya membaca (ETag dari kedua versi), tidak menulis.
- **Alasan:** (1) snapshot malas saat GET berpacu dengan kenaikan versi: GET yang membaca harga saat v7→v8 bisa menyimpan harga v8 berlabel v7,
  dan baris itu append-only sehingga salah selamanya; (2) data pajak milik core-pos tidak boleh tinggal di schema `catalog` (satu schema per modul,
  tanpa tulis lintas modul); (3) ditulis sekali per perubahan, bukan per GET.
- **Alternatif ditolak:** (i) `catalog.pos_snapshot` gabungan saat GET: race di atas + kepemilikan data pajak salah; (ii) core-pos menyalin harga
  dari event `CatalogChanged`: event asinkron, jadi ada jendela ketika klien sudah memakai versi baru sementara riwayat versi lama belum tercatat.
- **Dampak:** ERD (BA): hapus `catalog.pos_snapshot`, tambah `pos.tax_settings_history`; CORE_POS-005 (AC tulis riwayat dalam transaksi PUT);
  CORE_CATALOG-002 dan story modifier F1-CAT menaikkan versi lewat jalur yang sama; F1-OFF (snapshot) memakai facade. Multi-outlet: per outlet.
  VPS → AWS: tanpa dampak.

## Syarat "Diterima"
| # | Syarat |
|---|---|
| S1 | ARCHITECTURE §7/§7b dan KEPUTUSAN §3/§5 diperbarui dalam commit yang sama dengan status Diterima (ringkas, merujuk ADR ini) |
| S2 | Amandemen CORE_POS-002, CORE_IAM-001, dan ERD oleh BA, direview supervisor, adalah **Definition of Ready** untuk F1-OFF dan G1-10 |
| S3 | Sampai S2 selesai, CORE_POS-002 versi sekarang tetap berlaku untuk E1: klien **tidak** mengirim harga/total; server menghitung dari katalog kini |

## Permintaan ERD ke BA (`docs/data/ERD.md`, milik BA)
| Area | Isi |
|---|---|
| `device` | Siklus `active`→`retiring`→`revoked` + kolom `retiring_at`; `last_seen_at`, `app_version`, `last_receipt_seq` |
| `pos.order.flags` | `unverified_actor`, `staff_inactive` (+ yang sudah ada di ADR: `price_mismatch`, `receipt_no_conflict`, `late_sync`, `shift_closed`, `device_revoked`) |
| Staf | `pin_reset_required` (boolean + audit) |
| Laporan perangkat | `pending_offline_count` dan `attention_count` terpisah |
| `pos.order` | Total klien (`client_total`) dan nomor nota klien (`client_receipt_no`) disimpan di samping nilai resmi server |
| Riwayat versi | Diganti Amandemen 1: `catalog.price_snapshot` (core-catalog) + `pos.tax_settings_history` (core-pos), keduanya append-only |
| Katalog setelan §5 | `device.retire_drain_hours` = 72 (outlet) · `auth.device_sync_max_per_hour` = 30 (outlet) · `auth.offline_pin_window_hours` = 24 (sudah ada) |

## Setelan vs konstanta
| Nilai | Status | Alasan |
|---|---|---|
| `device.retire_drain_hours` 72, `auth.device_sync_max_per_hour` 30 | Setelan (Katalog setelan) | Bergantung pola operasional kafe (jam buka, jumlah kasir/perangkat) |
| `exp` token perangkat 90 hari, rotasi bila sisa < 60 hari | Konstanta (kode auth) | Parameter keamanan platform, bukan kebijakan kafe; keduanya saling terkait (rotasi < `exp`) dan diubah lewat ADR + test |
| Retensi idempotensi 30 hari | Konstanta (kode) | Terkait logika replay/`late_sync` (#7); bila berbeda per kafe, perilaku sinkron jadi tak seragam |
| Batas nota `last+1000` | Konstanta | Pagar integritas nomor nota, bukan kebijakan |

## Sumber
[1] majoo: https://majoo.id/aplikasi-kasir-online · https://majoo.id/panduan-pengguna/detail/154 ·
[2] Pawoon (App Store): https://apps.apple.com/id/app/pawoon-pos/id1546031246 ·
[3] Square offline: https://squareup.com/help/ca/en/article/7775-process-offline-payments-faq ·
[4] https://caniuse.com/background-sync · https://bugs.webkit.org/show_bug.cgi?id=201866 ·
[5] https://bugs.webkit.org/show_bug.cgi?id=181849 · [6] https://webkit.org/?p=10218 ·
[7] WebKit "Updates to Storage Policy": https://webkit.org/?p=14403 · [8] https://bugs.webkit.org/show_bug.cgi?id=271401 ·
[9] OWASP Password Storage: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html ·
[10] https://playwright.dev/docs/service-workers · https://playwright.dev/docs/network ·
[11] https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/
