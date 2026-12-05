# ADR-004 — Cetak: `PrinterAdapter`, `print_job`, Print Station
_2026-12-05 · Status: **Diusulkan** (project-manager, menunggu review supervisor) · Terkait: ARCHITECTURE §7b (K6, K20), KEPUTUSAN §3/§8,
ERD core-device (`printer`, `print_route`, `print_job`) + §5 `auto_print`, BR-03 laci, BR-04-12/15, BR-05-10, ADR-001 (outbox/SSE), ADR-003,
BACKLOG G1-10 ×2, METODE M5/M8_

## Konteks
- Model K6 sudah final: dokumen dibuat fungsi murni → `PrinterAdapter`. Saat online, `print_job` server dikirim lewat SSE. Saat offline,
  POS mencetak langsung. Di iPad, AirPrint hanya bisa dipicu ketukan pengguna.
- Fakta platform:
  - Web Bluetooth hanya mendukung BLE (GATT). Banyak printer termal murah memakai Bluetooth Classic (SPP), sehingga tidak muncul di
    pemilih perangkat [1][2].
  - Chrome Android mendukung Web Serial lewat RFCOMM untuk perangkat yang sudah dipasangkan (intent-to-ship M137) [3].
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
| 2 | `PrinterAdapter` | Antarmuka `{ kind, connect() /* dari ketukan */, ready(), print(bytes): Promise<void>, printSync?(html): void }`. Implementasi: **WebBluetooth** (BLE, `acceptAllDevices` + `optionalServices` UUID printer umum `18f0`, `e7810a71-…`, `49535343-fe7d-…`; data dipotong ≤180 B dan dikirim dengan `writeValueWithoutResponse` diberi jeda). **WebUSB** (OTG; `getDevices()` menyambung ulang tanpa ketukan bila izin tersimpan). **WebSerial** (Bluetooth Classic SPP, Chrome Android ≥137, printer dipasangkan dulu di Pengaturan Android) — **hanya dibangun bila printer pilot ternyata Classic-only** (+1 story). **AirPrint** (`window.print()`). Transport dipilih menurut `printer.connection` |
| 3 | AirPrint sinkron | Dokumen HTML dirender ke kontainer cetak tersembunyi **sebelum** ketukan, dari data di memori. Handler "Bayar" (offline) atau "Cetak" memanggil `printSync` sebagai pernyataan pertama, tanpa `await` sebelumnya; kerja async (tulis antrean) dijalankan sesudahnya. Pada "Bayar" offline, item antrean sudah berstatus `draft` sebelum ketukan (ADR-003 #3), sehingga tidak ada struk tercetak tanpa order tercatat. Tipe `printSync(): void` mencegah `await` |
| 4 | `print_job` online | Pemanggil (core-pos saat `OrderPaid`, core-shift saat tutup shift, mod-kds untuk tiket) memanggil `CoreDevice.enqueuePrint(tx, {routeKey, renderPayload, payloadVersion, sourceRef})` di dalam transaksinya. core-device mencari `print_route` → printer → perangkat host, lalu menulis `print_job` `queued` + outbox `PrintJobQueued` (ADR-001). Bila `auto_print=tidak`, job baru dibuat saat ketukan "Cetak" (`POST /print-jobs`, juga untuk cetak ulang). `station:<id>` selalu otomatis; rute ini ke printer `airprint` ditolak (BR-04-15) |
| 5 | Ambil job | Perangkat host menerima `PrintJobQueued` lewat SSE. Saat SSE putus atau tidak tersedia (Quick Tunnel), **fallback polling** `GET /device/print-jobs?status=queued` tiap 5 dtk. `POST …/claim` adalah `UPDATE … WHERE status='queued'` atomik → `claimed` dengan `lease_until` 60 dtk. Hasil dikirim lewat `POST …/result {printed\|failed, error}`. Lease habis → `failed` → `queued` lagi, maks 3 percobaan, setelah itu tetap `failed` dan muncul peringatan di layar kasir. Pengiriman at-least-once; host melewati job yang `sourceRef`-nya baru saja dicetak lokal (anti-cetak-ganda, ADR-003 #1) |
| 6 | Offline | POS mencetak langsung ke printer yang tersambung. Struk mengikuti `auto_print` di snapshot; salinan pesanan otomatis bila outlet punya rute `order_copy` atau stasiun KDS (BR-04-15). Payload sinkron membawa `printedLocally[]`, lalu core-pos memanggil `enqueuePrint(tx, {…, origin: 'offline_local'})` yang langsung berstatus `printed` tanpa SSE. Tiket KDS `late_sync` tidak membuat job stasiun (BR-05-10). iPad offline tanpa printer AirPrint di LAN hanya menampilkan struk di layar; cetak ulang setelah online |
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
| Testcontainers | `enqueuePrint` di dalam transaksi (rollback = tanpa job), routing, dua klaim paralel (satu menang), lease habis, `offline_local` tanpa SSE, tolak `station`→`airprint`, isolasi tenant |
| Opsional | Emulator `escpresso` (TCP 9100, MIT) [9] untuk melihat byte dari skrip Node |
| Perangkat nyata (M8) | Android Chrome + printer kafe pilot, iPad Home Screen + AirPrint (AC G1-10), lewat Quick Tunnel dengan polling |

## Risiko & mitigasi
| Risiko | Mitigasi |
|---|---|
| Printer fisik belum ada (beli setelah klien bayar) | Survei printer calon pilot (merek, BLE/Classic/USB, 58/80 mm) **sebelum spec G1-10 ditulis**. Uji di printer kafe saat onboarding menjadi syarat go-live. HP Android lama founder dipakai sebagai Print Station (Rp0) |
| Printer pilot Classic-only | WebSerial (+1 story), atau kabel OTG ke port USB printer |
| iPad tanpa printer AirPrint | Tidak bisa mencetak saat offline; sudah diterima (KEPUTUSAN §3) |
| Perubahan kebijakan BT/Serial di Chrome | Smoke test di perangkat nyata tiap rilis besar Chrome; USB sebagai cadangan |

## Konsekuensi & tindak lanjut
- (+) Satu renderer untuk online, offline, dan native nanti. Cetak bisa diuji otomatis tanpa printer fisik.
- (−) Transport ditulis dan dirawat sendiri. Kualitas BLE berbeda-beda antar merek printer.
- **BA**: atribut ERD `printer` (`connection`, `paper_width`, `columns`?, `host_device_id`) dan `print_job` (`payload_version`,
  `source_ref`, `lease_until`, `attempts`), plus spec G1-10 ×2. **BE**: `enqueuePrint`, endpoint klaim/hasil/polling.
  **FE**: encoder, adapter, `/print-station`. **DevOps**: Permissions-Policy tidak memblokir `bluetooth`/`usb`/`serial`.
- Bila diterima: perbarui ARCH §7b (WebSerial, lease, polling), KEPUTUSAN §3 (transport Classic), dan ROADMAP §6.

## Sumber
[1] MDN `requestDevice`: https://developer.mozilla.org/docs/Web/API/Bluetooth/requestDevice ·
[2] Chrome, Web Bluetooth: https://developer.chrome.com/docs/capabilities/bluetooth ·
[3] Intent to Ship Web Serial over Bluetooth on Android: https://groups.google.com/a/chromium.org/g/blink-dev/c/BqUGCcurReE ·
https://developer.chrome.com/blog/serial-over-bluetooth ·
[4] https://github.com/NielsLeenheer/WebBluetoothReceiptPrinter · https://lists.w3.org/Archives/Public/public-web-bluetooth-log/2025Jan/0011.html ·
[5] https://developer.mozilla.org/en-US/docs/Web/API/USB · https://caniuse.com/webusb ·
[6] https://developer.apple.com/forums/thread/87624 · [7] https://bugs.webkit.org/show_bug.cgi?id=225559 ·
[8] https://docs.wcpos.com/hardware/printers/receipt-width · https://python-escpos.readthedocs.io/en/latest/printer_profiles/available-profiles.html ·
[9] https://docs.rs/crate/escpresso/0.1.0
