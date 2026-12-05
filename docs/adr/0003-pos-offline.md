# ADR-003 — POS offline: snapshot, antrean, sinkron, PWA
_2026-12-05 · Status: **Diusulkan** (project-manager, menunggu review supervisor) · Terkait: ARCHITECTURE §7/§7b, KEPUTUSAN §3/§5,
ERD §3–§5 (`catalog_version`, `pos.order.flags`, `device.*`), BR-03-8/11/12, BR-04-9..12, BR-05-10, CORE_IAM-002/003, PLATFORM-003,
SIT-00, ADR-004, METODE M5/M8_

## Konteks
- Server rumah dan internet kafe bisa mati (tanpa SLA), sementara kasir harus tetap menjual tunai. majoo dan Pawoon tetap menjual saat
  offline dan mengirim data otomatis setelah online [1][2]. Square membatasi metode bayar saat offline, dan antrean offline hilang bila
  app dihapus atau logout [3].
- Aturan dasarnya sudah final (ARCH §7). ADR ini menetapkan **cara** penerapannya: penyimpanan, sinkron, keamanan, PWA, dan uji (syarat M5).
- Fakta platform: Safari/iOS tidak punya Background Sync [4], jadi sinkron hanya berjalan saat app terbuka. App Home Screen iOS punya
  storage sendiri, terpisah dari Safari [5], dan tidak kena batas 7 hari ITP [6]. `persist()` dikabulkan WebKit secara heuristik (Home
  Screen) dan bisa bernilai `false` di tab Safari [7][8]. Kuota per origin bisa mencapai 60% disk [7].
- E1 sudah menyimpan token perangkat dan keranjang di Dexie (`apps/staff/src/lib/device.ts`). Saat ini nomor nota online dibuat server
  (CORE_POS-002), dan server menghitung ulang semua harga.

## Keputusan
| # | Topik | Keputusan |
|---|---|---|
| 1 | Pola tulis | **Local-first untuk order tunai POS**, baik online maupun offline. Order ditulis ke antrean Dexie lebih dulu, baru dikirim. Dengan satu jalur, kode offline ikut teruji setiap hari. Non-tunai, open bill, void/refund tetap online langsung (tanpa antrean) |
| 2 | Snapshot | Tabel Dexie `snapshot` per outlet berisi menu, `outlet_tax_settings`+`version`, metode bayar, rute+printer (`auto_print`), staf (id, nama, izin, `pinStatus`), outlet (kode, tz, `day_cutoff`, header/footer, NPWPD), setelan `auth.*`, status shift terakhir perangkat, `lastReceiptSeq`, `serverTime`. Diambil lewat `GET /pos/snapshot` dengan `ETag` (304 bila tetap): saat login, tiap 5 mnt selama online, dan saat event katalog/setelan. Snapshot lama diganti secara atomik dalam satu transaksi Dexie |
| 3 | Antrean | Tabel `outbox` FIFO per perangkat: `id` (UUIDv7 = `Idempotency-Key` = id entitas), `kind` (`shift.open`/`order.cash`/`auth.offline_log`), `v` (versi skema), `payload`, `createdOffline`, `status` (`draft`→`pending`→`sent`/`needs_attention`), `attempts`, `lastError`. Uang disimpan sebagai string desimal (pola E1). Item hanya dihapus 7 hari setelah ack. Antrean **tidak pernah** dikosongkan otomatis: pairing ulang atau ganti outlet ditolak selama masih ada item `pending` |
| 4 | Nomor nota | **Klien selalu mengusulkan** `receiptSeq` = `lastReceiptSeq`+1, online maupun offline, sehingga nomor di struk yang sudah tercetak tidak berubah bila respons hilang. Server menerima nomor itu dan menyimpan `device.last_receipt_seq` = max. Bila nomor bentrok, server menambah sufiks dan flag `receipt_no_conflict` (BR-04-12) |
| 5 | Sinkron | Satu pengirim per perangkat (Web Locks, aman bila ada dua tab), FIFO, satu request sekaligus. Pemicu: item baru, event `online`, `visibilitychange`, dan tiap 15 dtk selama ada item `pending`. Status koneksi diambil dari hasil request atau ping `GET /health` (timeout 8 dtk), tidak hanya dari `navigator.onLine`. Galat jaringan/5xx/429 → coba lagi dengan backoff 1→60 dtk + jitter ±20% dan hormati `Retry-After`. 401 → ambil token baru. 2xx/replay → `sent`. 4xx lain → `needs_attention`: item tetap disimpan, tampil di layar, dikirim ke Sentry, dan antrean lanjut. Item yang lebih tua dari masa simpan idempotensi (30 hari, PLATFORM-003) → `needs_attention` |
| 6 | Auth sinkron | Item dikirim dengan token PIN kasirnya bila token itu masih ada (`POST /pos/orders`, semua guard berlaku). Bila tidak ada (login PIN offline, sesi habis, staf dinonaktifkan), token perangkat ditukar lewat `POST /auth/device-sync` menjadi JWT 15 mnt `scope=pos.sync`, yang hanya diterima `POST /pos/sync/*`. Server memeriksa bahwa kasir anggota outlet itu. Kasir nonaktif/tanpa izin → order diterima dengan flag `staff_inactive`, tidak macet di 401 (AC F1-OFF). Perangkat `revoked` hanya boleh menyinkronkan antrean lama, dengan flag `device_revoked` |
| 7 | Harga & konflik | Payload membawa `catalogVersion`, `taxVersion`, harga satuan dari snapshot, dan total klien. Bila versi = versi server kini: server menghitung ulang, dan hasil yang berbeda dianggap bug (422 → `needs_attention`). Bila versi lama: server menyimpan harga klien (uang yang benar-benar diterima) dengan flag `price_mismatch`, dicek ulang terhadap invarian ERD §4. Shift tertutup/tumpang tindih → `shift_closed`/`shift_overlap`. Tiket KDS → `late_sync` (BR-05-10). Server tidak pernah menolak order lunas karena alasan bisnis (BR-04-11) |
| 8 | Shift offline | Buka shift offline hanya bila status terakhir di snapshot = tidak ada shift terbuka. Item `shift.open` (`opened_offline`) masuk antrean sebelum order-order di shift itu. `business_day` tetap dibuat server (BR-03-11) |
| 9 | PIN offline | Setiap login PIN online yang sukses membuat verifier lokal: PBKDF2-SHA256 (WebCrypto), salt 16 B, iterasi dikalibrasi ≤500 ms di tablet acuan (target 600k [9], minimum 100k). PIN sendiri tidak disimpan. Verifier berlaku `auth.offline_pin_window_hours` (24 j) sejak login online terakhir, dan dihapus bila staf `blocked`, nonaktif, atau hilang dari snapshot. Lockout lokal memakai `auth.pin_*` dari snapshot (BR-03-12, CORE_IAM-002). Login dan gagal login offline diunggah sebagai `auth.offline_log` → audit. PIN hanya disimpan di memori selama sesi offline, untuk naik otomatis ke sesi online |
| 10 | Dilarang offline | Saat offline, tombol QRIS/EDC, void/refund, tutup shift, dan open bill dinonaktifkan dengan alasan tertulis. Server juga menolak tutup shift bila `pending_offline_count > 0` (BR-03-8). Modifier dan diskon manual tetap boleh bila datanya ada di snapshot; server memeriksa ulang dan memberi flag bila tidak sesuai |
| 11 | Jam | Selisih jam perangkat dihitung dari `serverTime`/header `Date` dan disimpan; `client_created_at` = jam perangkat + selisih itu |
| 12 | PWA | `vite-plugin-pwa` (Workbox `generateSW`, versi exact, disahkan devops). App shell di-precache. `navigateFallback` hanya untuk `/pos*`. Respons `/api` **tidak di-cache**, supaya data offline hanya punya satu sumber: Dexie. Manifest memakai `scope` dan `start_url` `/pos`, `display: standalone`. Service worker baru (mode `prompt`) dipasang hanya saat antrean dan keranjang kosong |
| 13 | iPad | Mode offline hanya aktif bila app berjalan standalone (`navigator.standalone` / `display-mode: standalone`). Di tab Safari muncul banner "Pasang ke Home Screen" dan order hanya bisa online. Pairing dilakukan **di dalam** app Home Screen. App memanggil `navigator.storage.persist()`; hasil `persisted()` dan `estimate()` ditampilkan di halaman perangkat dan dicek saat onboarding |
| 14 | Versi kontrak | Setiap item membawa `v`. API sinkron menerima versi kini dan versi sebelumnya (N-1) sampai semua perangkat melaporkan `pending=0` di versi baru (`device.app_version`). Ini menutup "ADR evolusi kontrak" (ROADMAP §6) untuk bagian antrean |
| 15 | Token & CSP | Token perangkat tetap di IndexedDB, dilindungi **CSP** (rekomendasi SIT-00) lewat `_headers` Cloudflare Pages: `default-src 'self'; script-src 'self' 'sha256-<tema>'; connect-src 'self' <API>; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`, ditambah `require-trusted-types-for 'script'` (Chromium). Masa berlaku dan rotasi token ditetapkan di story pairing (G1-3) |

## Alternatif ditolak
| Alternatif | Alasan |
|---|---|
| Online-first, antrean hanya saat offline | Dua jalur kode. Order yang responsnya hilang jadi ambigu (nomor nota berubah, struk tercetak dua kali) |
| Cache respons API di service worker sebagai snapshot | State server punya dua salinan, token/PII ikut ter-cache, dan versinya tidak terkontrol |
| Background Sync API | Tidak tersedia di Safari/iOS [4] |
| Token perangkat di cookie HttpOnly | Butuh CSRF + CORS credentials dan mengubah auth E1, padahal verifier PIN offline tetap harus disimpan lokal. Ditinjau ulang bila ada temuan pentest atau tenant >10 |
| Sinkron hanya dengan token PIN staf / hash argon2id dari server | Antrean milik staf nonaktif macet di 401; hash server bocor ke klien. Verifier cukup dibuat perangkat saat login online |

## Dampak jangka panjang
| Arah | Dampak |
|---|---|
| Fase 2–3 | `OrderPaid` dari order offline baru terbit saat sinkron. Inventory memotong stok terlambat (stok minus diberi flag), poin/promo CRM hanya online, accounting menjurnal pada tanggal hari usaha order (bukan tanggal sinkron) |
| Multi-outlet | Perangkat terikat ke satu outlet, snapshot dan antrean per outlet, sehingga tidak ada konflik lintas outlet |
| VPS → AWS | Tidak berubah selama origin `app.seduhin.biz.id` tetap. **IndexedDB terikat origin**: mengganti domain frontend menghapus pairing dan antrean, jadi antrean wajib dikuras sebelum ganti origin |
| App native | Antrean, payload, dan `PrinterAdapter` (ADR-004) dipakai ulang; hanya penyimpanan yang diganti |
| Setelan | `pos.offline_enabled` per outlet (majoo punya "Mode Online" wajib [1]) adalah kandidat setelan, ditunda pasca-pilot |

## Uji
| Lapis | Isi |
|---|---|
| Vitest + fake-indexeddb | Urutan antrean, retry/backoff (jam palsu), `needs_attention`, item tetap ada setelah upgrade skema Dexie, verifier dan lockout PIN, penggantian snapshot |
| Testcontainers | Sinkron: replay, flag (`price_mismatch`, `staff_inactive`, `device_revoked`, `shift_overlap`), nota bentrok, `scope=pos.sync` ditolak di luar `/pos/sync/*`, isolasi tenant |
| Playwright Chromium + WebKit | `context.setOffline(true)` → jual tunai → reload offline (shell dari service worker) → online → terkirim tanpa ganda, dan tombol terlarang nonaktif. Catatan: respons yang dilayani service worker tidak terlihat oleh routing Playwright [10] |
| Perangkat nyata (M8) | Lewat Cloudflare Quick Tunnel (HTTPS, tanpa SSE, ≤200 request in-flight [11]). Skenario: mode pesawat di tengah bayar, tutup paksa app, restart tablet, iPad Home Screen + `persist()`, dua perangkat dengan nota bentrok. Hostname Quick Tunnel berganti tiap run, jadi app harus dipasang dan di-pairing ulang. Uji tidak bergantung pada SSE (snapshot dan job memakai polling) |
| QA keamanan | XSS → IndexedDB (CSP), payload antrean dimanipulasi, brute force PIN offline, token sinkron dipakai di luar `/pos/sync/*` |

## Konsekuensi
- (+) Satu jalur tulis. Order lunas tidak hilang dan tidak ganda, dan antrean staf nonaktif tidak macet.
- (−) Verifier PIN 6 digit bisa di-brute-force bila IndexedDB tersalin. Paparannya setara dengan token perangkat yang ada di storage
  yang sama. Risiko ini diterima: jendela verifier 24 j dan perangkat bisa dicabut. Pengikatan token ke perangkat (kunci WebCrypto
  non-extractable/DPoP) ditunda.
- (−) Kontrak CORE_POS-002 berubah: request membawa `receiptSeq`, versi snapshot, harga, total, dan `clientCreatedAt`.
- Tindak lanjut: **BA** (ERD: flag `staff_inactive`, `device.app_version`, audit `auth.pin_offline_*`; story F1-OFF-1..5 + perubahan
  CORE_POS-002) · **BE** (`/pos/snapshot`, `/auth/device-sync`, `/pos/sync/*`) · **FE** (Dexie v2, pengirim, PWA) · **DevOps**
  (`vite-plugin-pwa`, CSP `_headers`, runbook Quick Tunnel). Bila diterima: perbarui ARCH §7, ROADMAP §6, dependensi BACKLOG F1-OFF.

## Sumber
[1] majoo, kasir online & mode online: https://majoo.id/aplikasi-kasir-online · https://majoo.id/panduan-pengguna/detail/154 ·
[2] Pawoon POS (App Store): https://apps.apple.com/id/app/pawoon-pos/id1546031246 ·
[3] Square offline: https://squareup.com/help/ca/en/article/7775-process-offline-payments-faq ·
[4] https://caniuse.com/background-sync · https://bugs.webkit.org/show_bug.cgi?id=201866 ·
[5] https://bugs.webkit.org/show_bug.cgi?id=181849 · [6] https://webkit.org/?p=10218 (klarifikasi Home Screen) ·
[7] WebKit "Updates to Storage Policy": https://webkit.org/?p=14403 · [8] https://bugs.webkit.org/show_bug.cgi?id=271401 ·
[9] OWASP Password Storage: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html ·
[10] https://playwright.dev/docs/service-workers · https://playwright.dev/docs/network ·
[11] Quick Tunnel: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/
