# CORE_POS-003 — Layar kasir POS (Android & iPad): keranjang, pratinjau pajak, bayar tunai
**Modul:** CORE_POS (frontend `apps/staff`) · **BP:** BP-04.S1, S4–S6; BR-04-3/4/10/12 · **Estimasi:** ≤1 hari agen · **Status:** Approved
**Dependensi:** kontrak CORE_POS-002 dan CORE_CATALOG-001 (mulai dengan MSW), CORE_POS-001 (`pos/pricing`), layar CORE_IAM-001 &
CORE_SHIFT-001; smoke terhadap API nyata setelah CORE_POS-002 dan CORE_CATALOG-001 selesai
**Konteks (≤5):** `CLAUDE.md`, `BP-04`, `E1-seed.md`, `CORE_POS-002.md` (kontrak), prototipe branch `main` `pos.html` + `pos.css`.

**User story:** Sebagai kasir counter, saya memilih item, melihat total sesuai setelan pajak outlet, menerima uang tunai, dan
mendapat nomor nota serta kembalian, agar pelanggan dilayani cepat tanpa order ganda walau saya mengetuk dua kali.

## Aturan
- Acuan visual: prototipe branch `main` `pos.html` panel `#panel-cashier` (grid katalog + filter kategori kiri, kolom register kanan;
  token warna `pos.css`). **1 screenshot sampel Android dikirim ke pemilik sebelum dilanjutkan** ke iPad dan detail.
- Pratinjau total memakai `computeOrderTotals` + `applyCashRounding` dari `packages/contracts` dengan `taxSettings` dari `GET /pos/catalog`.
- Kunci idempotensi (UUIDv7) dibuat saat kasir menekan "Bayar" pertama kali dan **dipakai ulang** selama hasil belum pasti
  (timeout, jaringan putus, 5xx, 409 `IDEMPOTENCY_IN_PROGRESS`). Setelah 4xx, kunci **diganti** hanya bila keranjang atau uang tunai
  diubah. Setelah 2xx, kunci dan keranjang dibuang.
- Keranjang, uang tunai, dan kunci yang tertunda disimpan di IndexedDB per perangkat, sehingga tetap ada setelah token 15 menit habis
  dan kasir login PIN ulang. `receiptSeq` dari respons disimpan per perangkat (persiapan nomor nota offline).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** MSW dengan katalog & setelan A·SNP **When** kasir menambah 1 Medium + 1 Large **Then** register menampilkan Subtotal Rp70.000, SC Rp3.500, PB1 Rp7.350, Pembulatan −Rp350, Total Rp80.500; untuk setelan B·SNP (include) 2 Medium + 1 Large → Total Rp89.000 dengan "PB1 termasuk Rp8.091"; angka sama dengan respons server | `cashier.totals-preview` |
| AC2 | **Given** total Rp80.500 **When** kasir menekan Uang pas / 50.000 / 100.000 atau mengetik nominal **Then** "Bayar" nonaktif sampai tunai ≥ total; 100.000 → kembalian Rp19.500; sukses menampilkan `SNP-K1-0001` + kembalian, lalu keranjang kosong dan `receiptSeq` 1 tersimpan | `cashier.cash-payment` |
| AC3 | **Given** ketuk ganda "Bayar", atau permintaan pertama timeout/5xx lalu dicoba lagi **Then** kedua kiriman memakai `Idempotency-Key` yang sama dan hanya 1 order tercipta; **Given** server membalas 422 `INSUFFICIENT_TENDER` (mis. total server lebih besar dari pratinjau karena setelan berubah) lalu uang tunai diubah **Then** kiriman berikutnya memakai kunci baru; tanpa perubahan → kunci lama | `cashier.idempotency-key` |
| AC4 | **Given** keranjang berisi 2 item dan pembayaran tertunda **When** access token habis (401) dan kasir login PIN ulang **Then** keranjang, uang tunai, dan kunci yang sama masih ada, dan pembayaran dilanjutkan dengan kunci itu; perangkat offline → "Bayar" nonaktif + "Butuh koneksi" | `cashier.persist-across-relogin` |
| AC5 | **Given** Chrome Android (tablet, landscape) dan Safari iPad **When** smoke alur login PIN → buka shift → order tunai terhadap API nyata (seed E1) **Then** lulus di profil `Galaxy Tab S4 landscape` dan `iPad (gen 7) landscape`; screenshot kedua perangkat dilampirkan untuk persetujuan pemilik | `e2e/pos-cash-order.spec.ts` |

## Sketsa kontrak
Memakai kontrak CORE_POS-002 (`POST /pos/orders`), CORE_CATALOG-001 (`GET /pos/catalog`) dan `pos/pricing` CORE_POS-001; tidak ada endpoint baru.
Penyimpanan lokal (Dexie): `cart { lines[], tendered, pendingIdempotencyKey? }`, `device { tenantId, outletId, lastReceiptSeq }`.
Bila token perangkat diganti dan `tid`/`oid` barunya berbeda dari yang tersimpan, store `cart` dikosongkan dan `lastReceiptSeq` direset
sebelum katalog baru dimuat (tidak ada keranjang atau kunci yang terbawa ke outlet/tenant lain).

## Dampak data
Server: tidak ada di luar CORE_POS-002 dan CORE_CATALOG-001. Klien: IndexedDB per perangkat (keranjang, kunci tertunda, `lastReceiptSeq`), tanpa data tenant lain.

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE | — | — |
| FE | Layar kasir, penyimpanan keranjang, aturan kunci, handler MSW, test AC1–4 (Vitest + MSW), smoke AC5, screenshot | `apps/staff/src/routes/pos/`, `apps/staff/src/features/order/`, `apps/staff/src/mocks/`, `packages/ui/` |
| DevOps | URL uji perangkat nyata lewat Cloudflare Tunnel staging; artefak screenshot Playwright di CI | `infra/`, `.github/` |

**Di luar scope:** diskon, modifier, open bill, QRIS/EDC/split, void/refund, cetak struk, antrean offline, KDS, tandai habis.
