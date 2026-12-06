# ADR-004 — Cetak: `PrinterAdapter`, `print_job`, Print Station
_2026-12-05, revisi r2 (review supervisor PR #16) · Status: **Diterima** 2026-12-06 (project-manager, disetujui supervisor r3 + orchestrator; syarat Definition of Ready G1-10 sama dengan ADR-003) · Terkait: ARCHITECTURE §7b (K6, K20), KEPUTUSAN §3/§8,
ERD core-device (`printer`, `print_route`, `print_job`) + §5 `auto_print`, BR-03 laci, BR-04-12/15, BR-05-10, ADR-001 (outbox/SSE), ADR-003,
BACKLOG G1-10 ×2, METODE M5/M8_

## Konteks
- Model K6 sudah final: dokumen dibuat fungsi murni → `PrinterAdapter`. Saat online, `print_job` server dikirim lewat SSE. Saat offline,
  POS mencetak langsung. Di iPad, AirPrint hanya bisa dipicu ketukan pengguna.
- Fakta platform:
  - Web Bluetooth hanya mendukung BLE (GATT). Banyak printer termal murah memakai Bluetooth Classic (SPP), sehingga tidak muncul di
    pemilih perangkat [1][2].
  - Chrome Android mendukung Web Serial lewat Bluetooth RFCOMM untuk perangkat yang sudah dipasangkan, mulai **Chrome 138** (stabil
    24 Jun 2025, release notes) [3].
  - `getDevices()`/sambung ulang Web Bluetooth masih di balik flag, jadi setelah reload perlu 1 ketukan "Hubungkan" [4].
  - WebUSB tersedia di Chrome Android, tidak ada di iOS [5].
  - Safari memblokir `window.print()` tanpa gestur, dan gestur hilang setelah kerja async [6][7].
- Pustaka `WebBluetoothReceiptPrinter` hanya mendukung printer "cat" GB0x/MX0x, bukan ESC/POS umum [4]. Karena itu transport ditulis
  sendiri.
- Lebar Font A: 58 mm = 32 kolom, 80 mm = 48 kolom (sebagian model 42) [8].
- Printer fisik belum dimiliki; pembelian menunggu klien membayar (KEPUTUSAN §8 #4).

## Keputusan
| # | Topik | Keputusan |
|---|---|---|
| 1 | Lapisan | Di `packages/contracts/src/print/` ada fungsi murni `renderReceipt`/`renderOrderCopy`/`renderShiftReport`/`renderKdsTicket(payload, {columns}) → PrintDoc`. Fungsi ini tanpa `Date`/`Intl`: waktu dan uang sudah diformat oleh pemanggil. `PrintDoc` = daftar op berversi: `text{align,bold,size}`, `row{left,right}`, `rule`, `feed`, `cut`, `drawer`. Op baru (QR, logo) = versi baru. Encoder tinggal di `apps/staff/src/features/print/`: `toEscPos(doc) → Uint8Array` (subset sendiri: `ESC @`, `ESC a`, `ESC E`, `GS !`, `GS V`, `ESC p`; karakter non-ASCII ditransliterasi) dan `toHtml(doc)` untuk AirPrint (`@page` 58/80 mm, monospace) |
| 2 | `PrinterAdapter` | Antarmuka `{ kind, connect() /* dari ketukan */, ready(), print(bytes): Promise<void>, printSync?(html): void }`. Implementasi: **WebBluetooth** (BLE, `acceptAllDevices` + `optionalServices` UUID printer umum `18f0`, `e7810a71-…`, `49535343-fe7d-…`; data dipotong ≤180 B dan dikirim dengan `writeValueWithoutResponse` diberi jeda; Web Bluetooth tidak membuka nilai MTU, jadi bila tulis pertama gagal, potongan turun ke **20 B** dan ukuran ini diingat per printer). **WebUSB** (OTG; `getDevices()` menyambung ulang tanpa ketukan bila izin tersimpan). **WebSerial** (Bluetooth Classic SPP, Chrome Android ≥138, printer dipasangkan dulu di Pengaturan Android) — **hanya dibangun bila printer pilot ternyata Classic-only** (+1 story). **AirPrint** (`window.print()`). Transport dipilih menurut `printer.connection` |
| 3 | AirPrint sinkron | Dokumen HTML dirender ke kontainer cetak tersembunyi **sebelum** ketukan, dari data di memori. Handler "Bayar" (offline) atau "Cetak" memanggil `printSync` sebagai pernyataan pertama, tanpa `await` sebelumnya; kerja async (tulis antrean) dijalankan sesudahnya. Pada "Bayar", item antrean sudah berstatus `draft` sebelum ketukan (ADR-003 #3). Bila app crash setelah struk tercetak, draft itu dipulihkan lewat dialog (ADR-003 #4), sehingga tidak ada struk tercetak tanpa order tercatat. Tipe `printSync(): void` mencegah `await` |
| 4 | `print_job` online | Pemanggil (core-pos saat `OrderPaid`, core-shift saat tutup shift, mod-kds untuk tiket) memanggil `CoreDevice.enqueuePrint(tx, {routeKey, renderPayload, payloadVersion, sourceRef})` di dalam transaksinya. core-device mencari `print_route` → printer → perangkat host, lalu menulis `print_job` `queued` + outbox `PrintJobQueued` (ADR-001). Bila `auto_print=tidak`, job baru dibuat saat ketukan "Cetak" (`POST /print-jobs`, juga untuk cetak ulang). `station:<id>` selalu otomatis; rute ini ke printer `airprint` ditolak (BR-04-15) |
| 5 | Ambil job | Perangkat host menerima `PrintJobQueued` lewat SSE. Saat SSE putus atau tidak tersedia (Quick Tunnel), **fallback polling** `GET /device/print-jobs?status=queued` tiap 5 dtk. Polling dan klaim hanya mengembalikan atau menerima job yang printernya ber-`host_device_id` = `did` token perangkat, di outlet token; selain itu 404. `POST …/claim` adalah `UPDATE … WHERE id=$1 AND status='queued' AND printer.host_device_id=did` atomik → `claimed` dengan `lease_until` 60 dtk. `POST …/result {printed\|failed, error}` hanya dari perangkat yang mengklaim. Lease habis → `failed` → `queued` lagi, maks 3 percobaan, setelah itu tetap `failed` dan muncul peringatan di layar kasir. Pengiriman at-least-once: cetak ganda hanya mungkin bila host crash setelah mencetak tetapi sebelum melapor |
| 6 | Satu aturan cetak order tunai (online & offline) | Sebelum item berubah `draft`→`pending`, perangkat POS mencetak sendiri setiap rute (`receipt`, `order_copy`) yang printernya dihost perangkat itu dan siap (Android BT/USB), atau dari ketukan AirPrint di iPad. Saat offline, rute stasiun KDS digantikan salinan pesanan (BR-04-15). Daftar rute yang **berhasil** dicetak ditulis ke `printedLocally[]` dalam transaksi Dexie yang sama dengan `pending`, lalu tidak pernah berubah. Server, di transaksi order: untuk tiap rute dalam `printedLocally[]` → `enqueuePrint(tx, {…, origin: 'offline_local'})` langsung `printed`, tanpa SSE. Untuk rute lain → job `server` biasa mengikuti `auto_print`. Karena daftar ikut dalam payload idempoten, setiap retry memberi hasil yang sama: **tidak ada cetak ganda maupun hilang**. Cetak lokal gagal → rute tidak masuk daftar → server membuat job. Tiket KDS order offline: `late_sync`, tanpa job stasiun (BR-05-10). Cetak ulang selalu lewat job manual. iPad tanpa printer AirPrint hanya menampilkan struk di layar. Nilai `offline_local` artinya "dicetak langsung perangkat", juga saat online; ganti nama → BA |
| 7 | Print Station | Route `/print-station` di `apps/staff` untuk perangkat `kind=print_station` (pairing G1-3). Tampilan layar penuh dengan Screen Wake Lock, status printer dan antrean, serta tombol "Hubungkan" setelah reload (BT). USB-OTG disarankan karena menyambung ulang tanpa ketukan. SOP outlet: charger terpasang, Chrome di depan, layar tidak tidur. Tidak perlu mode offline (tanpa server tidak ada job) |
| 8 | Format | Kolom ditentukan dari `printer.paper_width`: 58 → 32, 80 → 48. Override `printer.columns` (42/48) untuk model 80 mm yang berbeda. Struk memuat isi BR-04-12 (subtotal, diskon, SC, PB1, pembulatan, total, metode bayar, tunai/kembalian, NPWPD bila ada), header/footer outlet, nomor nota, kasir, dan waktu zona outlet. Struk offline diberi penanda `*offline*`. Op `drawer` (buka laci) hanya untuk pembayaran tunai |
| 9 | Kegagalan | Printer gagal tidak pernah menggagalkan order (pengecualian BP-04). Status printer selalu tampil di header POS |

## Alternatif ditolak
| Alternatif | Alasan |
|---|---|
| Server merender byte ESC/POS | Server harus tahu lebar/encoder tiap printer, padahal jalur offline tetap butuh renderer di klien: jadi ada dua implementasi |
| Pustaka `@point-of-sale/*` / `esc-pos-encoder` | Transport BLE-nya hanya untuk printer cat; fitur encoder lengkap (gambar, codepage) belum dibutuhkan; menambah dependensi. Ditinjau ulang bila butuh logo/QR |
| Cetak lewat app Android pihak ketiga (RawBT, intent) | Bergantung app luar, tidak bisa diuji otomatis, tidak ada di iPad |
| iPad sebagai host job server | Safari memblokir cetak tanpa ketukan [6] (K20) |
| App native iOS | Apple Developer Program berbayar; ditunda (KEPUTUSAN §8 #5) |

## Dampak jangka panjang
| Arah | Dampak |
|---|---|
| KDS / Fase 2–3 | Tiket stasiun dan laporan memakai jalur yang sama. Printer label cup (K10) cukup menambah adapter + renderer |
| QRIS dinamis | Op `qr` (ESC/POS `GS ( k`) masuk sebagai versi `PrintDoc` berikutnya |
| Multi-outlet | Rute, printer, dan Print Station per outlet; tidak ada state global |
| VPS → AWS | Tidak berubah: SSE + polling tetap lewat API |
| App native | Adapter `NativeBridge` memakai `PrintDoc` dan byte yang sama |

## Uji tanpa printer fisik
| Lapis | Isi |
|---|---|
| Unit (contracts) | Golden teks `PrintDoc` 32/48 kolom memakai angka E1-seed (exclude, include, pembulatan) |
| Encoder | Golden byte + dekoder ESC/POS kecil (util test) → teks bertanda `[B]`, `[CUT]`, `[DRAWER]` |
| Playwright | `addInitScript` memalsukan `navigator.bluetooth`/`usb` untuk menangkap byte, lalu didekode dan dibandingkan. AirPrint: `window.print` di-stub; test unit memastikan `print` sudah terpanggil sebelum microtask pertama handler |
| Testcontainers | `enqueuePrint` di dalam transaksi (rollback = tanpa job), routing, dua klaim paralel (satu menang), klaim/polling dari perangkat bukan host → 404, lease habis, `printedLocally[]` dikirim ulang → tanpa job ganda, `offline_local` tanpa SSE, tolak `station`→`airprint`, isolasi tenant |
| Opsional | Emulator `escpresso` (TCP 9100, MIT) [9] untuk melihat byte dari skrip Node |
| Perangkat nyata (M8) | Android Chrome + printer kafe pilot, iPad Home Screen + AirPrint (AC G1-10), lewat Quick Tunnel dengan polling |

## Risiko & mitigasi
| Risiko | Mitigasi |
|---|---|
| Printer fisik belum ada (beli setelah klien bayar) Survei printer kafe (merek, BLE/Classic/USB, 58/80 mm) adalah **butir checklist onboarding**: bukan keputusan pemilik dan tidak menahan spec G1-10, yang ditulis untuk BLE + USB + AirPrint. Uji di printer kafe saat onboarding menjadi syarat go-live. HP Android lama founder dipakai sebagai Print Station (Rp0) |
| Printer pilot Classic-only | WebSerial (+1 story), atau kabel OTG ke port USB printer |
| iPad tanpa printer AirPrint | Tidak bisa mencetak saat offline; sudah diterima (KEPUTUSAN §3) |
| Perubahan kebijakan BT/Serial di Chrome | Smoke test di perangkat nyata tiap rilis besar Chrome; USB sebagai cadangan |

## Konsekuensi & tindak lanjut
- (+) Satu renderer untuk online, offline, dan native nanti. Cetak bisa diuji otomatis tanpa printer fisik.
- (−) Transport ditulis dan dirawat sendiri. Kualitas BLE berbeda-beda antar merek printer.
- **BA**: atribut ERD `printer` (`connection`, `paper_width`, `columns`?, `host_device_id`) dan `print_job` (`payload_version`,
  `source_ref`, `lease_until`, `attempts`, nama nilai `offline_local` → `local`?), plus spec G1-10 ×2. **BE**: `enqueuePrint`, endpoint klaim/hasil/polling.
  **FE**: encoder, adapter, `/print-station`. **DevOps**: Permissions-Policy tidak memblokir `bluetooth`/`usb`/`serial`.
- Bila diterima: ARCH §7b (WebSerial, lease, polling, aturan `printedLocally[]`) dan KEPUTUSAN §3 (transport Classic) diperbarui dalam commit yang sama (disetujui orchestrator), lalu ROADMAP §6.

## Sumber
[1] MDN `requestDevice`: https://developer.mozilla.org/docs/Web/API/Bluetooth/requestDevice ·
[2] Chrome, Web Bluetooth: https://developer.chrome.com/docs/capabilities/bluetooth ·
[3] Chrome 138 release notes: https://developer.chrome.com/release-notes/138 · intent: https://groups.google.com/a/chromium.org/g/blink-dev/c/BqUGCcurReE ·
https://developer.chrome.com/blog/serial-over-bluetooth ·
[4] https://github.com/NielsLeenheer/WebBluetoothReceiptPrinter · https://lists.w3.org/Archives/Public/public-web-bluetooth-log/2025Jan/0011.html ·
[5] https://developer.mozilla.org/en-US/docs/Web/API/USB · https://caniuse.com/webusb ·
[6] https://developer.apple.com/forums/thread/87624 · [7] https://bugs.webkit.org/show_bug.cgi?id=225559 ·
[8] https://docs.wcpos.com/hardware/printers/receipt-width · https://python-escpos.readthedocs.io/en/latest/printer_profiles/available-profiles.html ·
[9] https://docs.rs/crate/escpresso/0.1.0
