# CORE_POS-001 — Domain pajak murni: PB1 include/exclude, SC, pembulatan tunai
**Modul:** CORE_POS (domain, tanpa I/O) · **BP:** BP-04.S4, BR-01-7, BR-04-3, BR-04-4 · **Estimasi:** ≤1 hari agen · **Status:** Approved
**Dependensi:** — (paralel dengan PLATFORM-001) · **Dibutuhkan oleh:** CORE_POS-002, CORE_POS-003
**Konteks (≤5):** `CLAUDE.md`, `BP-04` (BR-04-3/4), `BP-01` (BR-01-7), `ERD.md` §4–5.

**User story:** Sebagai owner kafe, saya ingin total nota dihitung sesuai setelan pajak outlet saya (harga termasuk/belum PB1, tarif,
SC, dasar SC, SC kena PB1, pembulatan tunai), agar struk benar dan rekap PBJT bisa dipertanggungjawabkan.

## Aturan (rumus lengkap: BR-04-3; notasi B, B_kena, G, G_kena, f, D_kena, D_bebas, D, SC_kena, t, sc, k sama)
- Satu fungsi murni dipakai server **dan** POS (pratinjau sekarang, hitung offline nanti): modul `pos/pricing` di `packages/contracts`,
  diekspor ulang oleh `core-pos/domain`. Tanpa `float`: semua nilai antara = pecahan bilangan bulat (bigint); r() setengah ke atas,
  hanya pada SC, PB1 (exclude), r(G_kena ÷ f) dan PB1_sc (include), dan bruto baris = r(harga × qty).
- Dasar SC selalu tanpa porsi PB1 (f); bagian SC dari baris kena PB1 (SC_kena) saja yang dikenai PB1. G = 0 → SC = 0.
- Diskon order dialokasikan pro-rata ke net baris (setelah diskon item): dibulatkan ke bawah, sisa rupiah ke pecahan terbesar,
  seri → `line_no` terkecil.
- Pembulatan tunai hanya untuk tender tunai, `rounding = kelipatan_bawah(total) − total` (≤0), tidak mengubah SC/PB1.

## Tabel contoh (dihitung manual, dicocokkan dengan skrip supervisor). Setelan: exc/inc · t · sc · dasar SC (A = setelah, Bf = sebelum diskon) · k
| # | Setelan | Baris (✕ = tidak kena PB1) | Diskon | B | G | G_kena | SC | PB1 (menu + SC) | Total |
|---|---|---|---|---|---|---|---|---|---|
| E-1 | exc·10%·0% (default) | 28.000 + 25.000 | — | 53.000 | 53.000 | 53.000 | 0 | 5.300 | 58.300 |
| E-2 | exc·10%·5%·A·k | 32.000 + 38.000 | order 10.000 → 4.571 / 5.429 | 70.000 | 60.000 | 60.000 | 3.000 | 6.300 | 69.300 |
| E-3 | exc·10%·5%·**Bf**·k | 32.000 + 38.000 | order 10.000 | 70.000 | 60.000 | 60.000 | 3.500 | 6.350 | 69.850 |
| E-4 | exc·10%·5%·A·**tanpa k** | 32.000 + 38.000 | order 10.000 | 70.000 | 60.000 | 60.000 | 3.000 | 6.000 | 69.000 |
| E-5 | exc·10%·5%·A·k | 32.000 + 85.000✕ | — | 117.000 | 117.000 | 32.000 | 5.850 | 3.360 | 126.210 |
| E-6 | exc·**0%**·5%·A | 32.000 + 38.000 | — | 70.000 | 70.000 | 70.000 | 3.500 | 0 | 73.500 |
| E-7 | exc·10%·0% | 12.345 | — | 12.345 | 12.345 | 12.345 | 0 | 1.235 (1.234,5 naik) | 13.580 |
| E-8 | exc·10%·10%·**Bf**·k | 44.000 + 66.000✕ | item 22.000 pada baris ✕ | 110.000 | 88.000 | 44.000 | 11.000 | 4.840 | 103.840 |
| I-1 | inc·10%·5%·A·k | 30.000 + 25.000 | — | 55.000 | 55.000 | 55.000 | 2.500 | 5.000 + 250 | 57.750 |
| I-2 | inc·10%·0% | 2×28.000 + 33.000 | — | 89.000 | 89.000 | 89.000 | 0 | 8.091 + 0 | 89.000 |
| I-3 | inc·10%·5%·A·**tanpa k** | 30.000 + 25.000 | — | 55.000 | 55.000 | 55.000 | 2.500 | 5.000 + 0 | 57.500 |
| I-4 | inc·10%·5%·A·k | 44.000 + 44.000✕ | — | 88.000 | 88.000 | 44.000 | 4.200 | 4.000 + 200 | 92.400 |
| I-5 | inc·10%·5%·**Bf**·k | 30.000 + 25.000 | order 5.500 → 3.000 / 2.500 | 55.000 | 49.500 | 49.500 | 2.500 | 4.500 + 250 | 52.250 |
| I-6 | inc·10%·10%·**Bf**·k | 44.000 + 66.000✕ | item 22.000 pada baris ✕ | 110.000 | 88.000 | 44.000 | 10.600 | 4.000 + 400 | 99.000 |
| I-7 | inc·10%·5%·A·k | 33.333 + 12.345✕ | order 1.000 → 730 / 270 | 45.678 | 44.678 | 32.603 | 2.086 | 2.964 + 148 | 46.912 |
| I-8 | inc·10%·5%·**Bf**·k | 33.000 | item 33.000 (komplimen, G = 0) | 33.000 | 0 | 0 | 0 | 0 + 0 | 0 |
Exclude: Total = G + SC + PB1. Include: Total = G + SC + PB1 atas SC (PB1 menu sudah di dalam G); `tax_total` = PB1 menu + PB1 atas SC.

**Cara membaca I-6/E-8 (dasar sebelum diskon, keranjang campuran):** D_kena = 44.000 ÷ f (40.000 include, 44.000 exclude), D_bebas =
66.000 (bruto ✕, diskonnya tidak mengurangi dasar SC). I-6: D = 106.000 → SC 10.600; SC_kena = 10.600 × 40.000 ÷ 106.000 = 4.000 →
PB1 atas SC 400. E-8: D = 110.000 → SC 11.000; SC_kena = 4.400 → PB1 = r((44.000 + 4.400) × 10%) = 4.840. I-7 menguji pecahan tak bulat:
D_kena = 32.603 ÷ 1,1 = 29.639,09…, D = 41.714,09… → SC r(2.085,70…) = 2.086; SC_kena = 1.482,1… → PB1 atas SC r(148,2…) = 148.

**Pembulatan tunai** (dasar: setelan E-2 tanpa diskon, 32.000 + 38.000 → SC 3.500, PB1 7.350, total 80.850):
| # | Mode · kelipatan · tender | Pembulatan | Ditagih |
|---|---|---|---|
| C-1 | ke bawah · 500 · tunai | −350 | 80.500 |
| C-2 | ke bawah · 1.000 · tunai | −850 | 80.000 |
| C-3 | ke bawah · 100 · tunai | −50 | 80.800 |
| C-4 | ke bawah · 500 · non-tunai | 0 | 80.850 |
| C-5 | nonaktif · tunai | 0 | 80.850 |
| C-6 | ke bawah · 100 · tunai, total E-1 58.300 | 0 | 58.300 |

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** setelan & baris tiap baris E-1..E-8 **When** `computeOrderTotals` **Then** B, G, G_kena, SC, PB1, Total persis sama dengan tabel | `pricing.exclude` (`it.each`) |
| AC2 | **Given** baris I-1..I-8 **When** `computeOrderTotals` **Then** sama dengan tabel, termasuk I-7 = 46.912 dan I-8 (G = 0) → SC 0, Total 0 | `pricing.include` |
| AC3 | **Given** baris C-1..C-6 **When** `applyCashRounding` **Then** pembulatan & ditagih sesuai tabel; SC 3.500 dan PB1 7.350 tidak berubah | `pricing.cash-rounding` |
| AC4 | **Given** E-2 / I-7 **Then** alokasi diskon 4.571 / 5.429 dan 730 / 270; **Given** ≥1.000 keranjang acak berbenih **Then** semua nilai bilangan bulat, G = Σ net baris, G_kena ≤ G, Total ≥ G, PB1 atas SC ≤ r(SC × t), −kelipatan < pembulatan ≤ 0 | `pricing.invariants` |
| AC5 | **Given** setelan di luar rentang (`tax_bp` > 1000, `sc_bp` > 10000, kelipatan ∉ {100, 500, 1000}) atau masukan salah (qty ≤ 0, diskon > bruto baris, diskon order > net, 0 baris) **When** validasi Zod **Then** galat bernama, fungsi tidak dipanggil | `pricing.validation` |

## Sketsa kontrak (`packages/contracts/src/pos/`)
| Unit | Bentuk |
|---|---|
| `OutletTaxSettings` (Zod) | `{ priceIncludesTax: bool, taxBp: int 0–1000, scBp: int 0–10000, scBase: 'after_discount'\|'before_discount', taxOnServiceCharge: bool, cashRoundingMode: 'none'\|'down', cashRoundingUnit: 100\|500\|1000 }` |
| `computeOrderTotals(input)` | masukan `{ lines: [{ lineNo, unitPrice, qty, taxable, itemDiscount }], orderDiscount, settings }` → `{ lines: [{ lineNo, gross, discount, net }], grossTotal, discountTotal, netTotal, taxableNetTotal, serviceCharge, taxMenu, taxOnServiceCharge, taxTotal, total }` |
| `applyCashRounding(total, settings, tender: 'cash'\|'non_cash')` | `{ rounding, payable }` |

**Dampak data:** tidak ada (fungsi murni). Nama keluaran dipetakan ke kolom `pos.order` di CORE_POS-002.
**Tugas:** BE — skema Zod, fungsi, 5 test (area `packages/contracts/src/pos/pricing*`, `apps/api/src/modules/core-pos/domain/`). FE — tidak
ada (dipakai di CORE_POS-003). DevOps — tidak ada. **Di luar scope:** modifier, promo/voucher, split tender, tarif PB1 berbeda per produk.
