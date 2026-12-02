# BP-05 Kitchen & Bar Fulfillment
**Tujuan:** item yang dipesan sampai ke stasiun yang tepat (bar/dapur) lewat layar dan/atau tiket cetak, diproses berurutan
dan waktunya terukur. **Aktor:** Barista, Koki, Pelayan/runner, Kasir. **Pemicu:** `OrderSubmitted`, `OrderLineVoided`.
**Fase:** 1 (MOD_KDS; pangkas scope: cukup tiket cetak).

```mermaid
sequenceDiagram
  participant POS as core-pos
  participant K as mod-kds
  participant D as core-device
  actor B as Barista/Koki
  POS->>K: OrderSubmitted (outbox)
  K->>K: Pecah baris per stasiun (S1)
  alt stasiun mode layar / keduanya
    K-->>B: Tiket muncul di layar via SSE (S2)
  end
  alt stasiun mode tiket / keduanya
    K->>D: print_job ke printer stasiun (S2)
  end
  B->>K: Mulai (S3) → Siap (S4) → Diserahkan (S5)
  K->>POS: facade CorePos.markLinesReady / markLinesServed (S4, S5)
  Note over POS: POS memancarkan OrderReady / OrderServed
  POS->>K: OrderLineVoided → item batal + slip BATAL (S6)
```

| Langkah | Uraian | Modul pemilik |
|---|---|---|
| BP-05.S1 | Handler `OrderSubmitted`: pecah baris ke stasiun lewat rute kategori/produk; satu tiket per order per stasiun per kiriman | mod-kds |
| BP-05.S2 | Keluaran per stasiun: `screen` (SSE), `ticket` (`print_job` server ke printer stasiun; tidak untuk tiket `late_sync`), atau `both` | mod-kds, core-device |
| BP-05.S3 | Staf mulai memproses tiket/item (`in_progress`) | mod-kds |
| BP-05.S4 | Item/tiket siap → facade `CorePos.markLinesReady`; core-pos memancarkan `OrderReady` (kasir/pelayan/pelanggan QR diberi tahu) | mod-kds → core-pos |
| BP-05.S5 | Pesanan diserahkan/diambil → `served`, timer berhenti → facade `CorePos.markLinesServed` (`OrderServed`) | mod-kds → core-pos |
| BP-05.S6 | Void baris → item tiket `cancelled`; stasiun mode tiket mencetak slip "BATAL" | mod-kds, core-device |
| BP-05.S7 | Panggil ulang tiket (recall) atau cetak ulang | mod-kds, core-device |

## Aturan bisnis
- **BR-05-1** Setiap outlet dengan MOD_KDS aktif wajib punya ≥1 stasiun dan satu stasiun bawaan untuk item tanpa rute.
- **BR-05-2** Mode keluaran per stasiun: default `ticket` (tiket cetak, lazim di kafe kecil tanpa tablet tambahan), dapat diatur
  Manager per stasiun menjadi `screen` (layar) atau `both` (KEPUTUSAN §4).
- **BR-05-3** Tambahan item pada open bill menghasilkan tiket baru (kiriman berikutnya), tidak mengubah tiket lama.
- **BR-05-4** Item bertanda "tanpa produksi" tidak dibuatkan tiket.
- **BR-05-5** Status tiket/item: `new → in_progress → ready → served`; `cancelled` dari status apa pun sebelum `served`.
  `ready` boleh dikembalikan ke `in_progress`. Status tiket = status item yang paling tertinggal, abaikan item batal (semua item ready → tiket ready) [S7].
- **BR-05-6** Timer mulai saat tiket dibuat. Ambang peringatan default 5 menit (rentang 1–59) dan terlambat default 10 menit
  (rentang 2–120, harus > peringatan), dapat diatur Manager per stasiun (`kds.station`) [S7].
- **BR-05-7** Tiket menampilkan nomor nota/antrean, kanal & tipe layanan, meja atau nama pelanggan, item, modifier, catatan.
- **BR-05-8** Urutan tampil FIFO berdasarkan waktu kirim; pesanan aggregator ditandai agar tidak tertukar dengan take away.
- **BR-05-9** Tiket tidak mengubah uang. Void/refund tetap diputuskan di POS (BP-04).
- **BR-05-10** Tiket dari order yang tersinkron setelah offline diberi flag `late_sync` (aturan sistem). Tiket `late_sync` tidak membuat
  `print_job` stasiun, karena salinan pesanan sudah dicetak lokal saat offline; di layar ditandai agar tidak dibuat dua kali.

## Pengecualian
- Layar KDS putus koneksi → saat tersambung lagi mengambil tiket yang terlewat lewat `?since=<seq>` (catch-up SSE, nomor urut outbox).
- Printer stasiun gagal → job `failed`, peringatan ke kasir, bisa cetak ulang atau dialihkan ke printer kasir.
- POS offline (internet outlet mati) → tiket tidak terkirim; POS mencetak salinan pesanan langsung ke printer yang tersambung ke
  perangkat itu (BR-04-15) untuk diserahkan manual ke bar/dapur. Saat sinkron, server mencatat cetakan itu sebagai `print_job`
  `origin=offline_local` berstatus `printed` dan membuat tiket dengan flag `late_sync`: tampil di layar (mode `screen`/`both`) dengan
  penanda, tetapi **tidak** dicetak ulang ke printer stasiun (BR-05-10).
- Pesanan dibatalkan setelah minuman dibuat → tercatat batal; pencatatan bahan terbuang lewat BP-06.

## Domain event
Mendengar `OrderSubmitted`, `OrderLineVoided`, `OrderVoided`. Tidak memancarkan event lintas modul sendiri; status siap/diserahkan
diteruskan lewat facade core-pos, yang memancarkan `OrderReady`/`OrderServed` untuk mod-table-qr dan mod-delivery.

## Modul opsional nonaktif
MOD_KDS nonaktif → event diabaikan; POS hanya mencetak struk (bisa dibuat salinan pesanan di printer kasir); kasir menandai
pesanan siap/diserahkan secara manual (BP-04.S11), sehingga pelanggan QR tetap melihat status siap.

## Android vs iPad
Layar KDS berjalan di keduanya. Tiket cetak online = `print_job` server, dicetak perangkat host printer: Bluetooth/USB di Android
(Print Station) atau printer AirPrint. Salinan pesanan saat offline: Android ke printer Bluetooth/USB-nya; iPad hanya bila printer
AirPrint ada di jaringan lokal, selain itu tidak bisa mencetak dan pesanan disampaikan lisan/layar kasir.
