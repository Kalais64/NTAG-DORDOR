# CORE_POS-008 — Diskon manual per item & per nota (persen, nominal, komplimen) dengan batas peran
**Modul:** CORE_POS (+ facade `CoreIam`) · **BP:** BP-04.S4–S6; BR-04-3/4/5/10/12/16 · **Backlog:** F1-POS-2 (P1) · **Estimasi:** 1 hari agen · **Status:** Ready
**Dependensi:** CORE_IAM-011 (`manualDiscountLimitBp`, `canOverrideDiscount`, `/auth/pin-override`, `verifyOverride`/`consumeOverride`), CORE_POS-007 (baris bermodifier, `expectedTotal`, `PRICE_CHANGED`), CORE_POS-001/005 (`computeOrderTotals`, `scBase`) · **Dibutuhkan oleh:** F1-REP, G1-10, F1-OFF
**Konteks (≤5):** `CLAUDE.md`, `BP-04` (BR-04-3/4/5/16), `ERD.md` §4–5, `CORE_IAM-011.md`, `CORE_POS-007.md`.

**User story:** Sebagai kasir, saya memberi diskon persen, nominal, atau komplimen per item maupun per nota dengan alasan tercatat
dan PIN atasan bila melewati batas peran saya, agar potongan terkendali, teraudit, dan pajak/SC tetap benar sesuai setelan outlet.

## Aturan
- **Input:** maks 1 diskon per baris (`lines[i].discount?`) dan 1 per nota (`orderDiscount?`): `{ type: 'percent', valueBp:
  1..10000, reason }` atau `{ type: 'fixed', amount: Rupiah >0, reason }`; `reason` wajib `singleLineText(200, 3)`.
- **Dasar persen:** diskon item = `roundHalfUp(lineGross × valueBp / 10000)`; diskon nota dihitung dari `Σ(lineGross −
  itemDiscount)`. `fixed` > bruto baris / dasar nota → 422 `DISCOUNT_EXCEEDS_BASE`. Komplimen = 100% (`valueBp: 10000` atau
  `fixed` = dasar) + alasan.
- **Urutan tetap (CORE_POS-001/005):** diskon item → diskon nota pro-rata ke net baris (sisa ke pecahan terbesar, seri → `lineNo`
  terkecil) → SC (`scBase`) → PB1 (DPP setelah diskon) → pembulatan SC/PB1 **sekali per nota** → pembulatan tunai (BR-04-16).
- **Batas peran (`bigint` eksak, dari DB):** `limit = CoreIam.manualDiscountLimitBp(tx, userId, outletId)`. Lolos tanpa override
  hanya jika tiap baris `itemDiscount × 10000 ≤ lineGross × limit` **dan** `discountTotal × 10000 ≤ grossTotal × limit`; selain itu
  tanpa token → 403 `DISCOUNT_OVERRIDE_REQUIRED { limitBp }`. Dengan `discountOverrideToken`: `verifyOverride` → kedua rasio dicek
  terhadap `effectiveMaxBp` (min klaim `maxBp`, batas approver terbaru); lewat → 403 `DISCOUNT_OVERRIDE_REQUIRED { limitBp:
  effectiveMaxBp }`; lolos → `consumeOverride(tx, token, ctx, 'order:<id>')` di transaksi order (0 baris → 401
  `OVERRIDE_TOKEN_USED`), `approved_by` = approver. Diskon dalam batas sendiri tidak mengonsumsi token yang ikut terkirim.
- **Total 0 hanya untuk komplimen:** `grandTotal = 0` sah **hanya bila `discountTotal > 0`**; produk Rp0 tanpa diskon tetap 400
  `VALIDATION` (`OrderAmountError`) — test `core-pos/domain/cash-order.test.ts:87` (total 0) tetap berlaku tanpa diubah.
- **Satu bentuk request bayar:** `payment: { kind: 'cash', tendered }` tetap wajib (hash idempotensi tidak ambigu). `tendered: 0`
  sah hanya bila tagihan 0; tagihan 0 + `tendered > 0` → 400 `VALIDATION`; tagihan > 0 + `tendered: 0` → 422 `INSUFFICIENT_TENDER`.
  Komplimen → order `paid`, `paid_total = 0`, **tanpa** baris `pos.payment` (`amount > 0` tetap), respons `order.payment: null`.
- **`OrderPaid@1` dilonggarkan di versi sama:** `payments` `.min(1)` → `.min(0)` + field opsional `discountTotal`. Syarat: registry
  `listeners: []` untuk `OrderPaid@1` dan SSE hanya membawa `orderId`, jadi tidak ada konsumen yang bergantung pada ≥1 pembayaran.
  Test `order-paid.v1-compat` memastikan `listeners` kosong; story yang menambah pendengar pertama wajib mengganti assertion ini
  dengan test bahwa handlernya menerima `payments: []` (calon amandemen ADR-001 §9, Permintaan ke PM).
- **Idempotensi (lanjutan CORE_POS-007 M):** setelah 403/401 lalu kasir mengambil token baru, body berubah → FE wajib kunci baru
  (kunci lama + body beda → 422 `IDEMPOTENCY_KEY_REUSED`). Replay body sama → respons tersimpan, token tidak dikonsumsi ulang.
- **Audit & data:** tiap diskon → `pos.order_discount` (append-only); satu audit `pos.discount.apply` per order berdiskon
  (`actor`, `approved_by`, `reason`, `after`). MOD_CRM nonaktif tidak memengaruhi diskon manual (BR-04-5).
- **Offline:** override PIN **dilarang offline** (calon amandemen ADR-003 di F1-OFF). Diskon dalam batas sendiri saat offline
  dicek ulang server saat sinkron (flag + audit; aturan rinci di F1-OFF). Sampai F1-OFF, Bayar tetap nonaktif saat offline.
- **FE Android & iPad identik:** sheet diskon (% / Rp / Komplimen, preset alasan + ketik), pratinjau <100 ms; melewati batas
  membuka dialog pilih atasan (`canOverrideDiscount`, tanpa diri sendiri) + PIN 6 digit kirim otomatis dengan `maxDiscountBp` =
  rasio terbesar (dibulatkan ke atas); target ketuk ≥44 px.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Pajak/SC & dasar persen.** **Given** angka CORE_POS-001 (32k+38k, diskon nota 10k) **When** `scBase=after_discount` → SC 3.000, PB1 6.300, total 69.300; `before_discount` → SC 3.500, PB1 6.350, total 69.850; include + `before_discount` (30k+25k, diskon 5.500) → 52.250; diskon item 10% (dari bruto baris) + nota 10% (dari Σ net setelah diskon item) + pembulatan tunai 500 → SC/PB1 tidak berubah oleh pembulatan; `order_discount` + 1 audit tersimpan, replay tidak menggandakan | `order-discount.pricing-scbase` |
| AC2 | **Komplimen.** **When** nota 100% + `payment {cash, tendered: 0}` → 201 `grandTotal 0`, `payment: null`, 0 baris `pos.payment`, `OrderPaid` `payments: []` + `discountTotal`; `tendered: 5000` → 400; produk Rp0 tanpa diskon → 400 `VALIDATION` (test lama `cash-order.test.ts:87` lulus); `order-paid.v1-compat` lulus | `order-discount.complimentary` |
| AC3 | **Batas & alasan.** **Given** Sari (`kasir`, 0%) **When** diskon 5% tanpa token → 403 `{ limitBp: 0 }`; batas kasir 10% → item 10% → 201 (`approved_by` null); 1 item 15% atau item 10% + nota 5% → 403; `reason` kosong/`"ok"`/memuat `\n` → 400; `fixed` > dasar → 422 `DISCOUNT_EXCEEDS_BASE` | `order-discount.limits-and-validation` |
| AC4 | **Override.** **Given** token Mila `maxBp 2500` **When** order diskon 25% → 201, `approved_by` Mila, grant `consumed_ref = order:<id>`; diskon 30% → 403 `{ limitBp: 2500 }` dan token masih bisa dipakai; token sama di order kedua atau 2 order paralel → tepat satu 201, lainnya 401 `OVERRIDE_TOKEN_USED`; `INSUFFICIENT_TENDER`/`PRICE_CHANGED` lalu retry kunci baru → 201 | `order-discount.override` |
| AC5 | **Isolasi tenant & RLS.** Token perangkat/tenant lain → 401; `withTenant(B)` membaca `pos.order_discount` A → 0 baris; `app` UPDATE/DELETE `order_discount` → ditolak | `order-discount.tenant-isolation` |
| AC6 | **FE.** **Given** layar kasir (MSW & API nyata) **When** diskon item/nota/komplimen + alasan **Then** pratinjau mengikuti `scBase`; melewati batas → dialog atasan (hanya `canOverrideDiscount`) + PIN; 403/401 → minta ulang + kunci idempotensi baru; nota sukses menampilkan diskon & total hemat; komplimen lunas tanpa uang; offline → Bayar nonaktif; lulus `Galaxy Tab S4 landscape` & `iPad (gen 7) landscape` | `cashier.discount-override`, `e2e/pos-order-discount.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/{pos,common}/`)
| Bagian | Bentuk (Zod) |
|---|---|
| `ManualDiscountInputSchema` (strict) | discriminatedUnion `type`: `{ percent, valueBp: int 1..10000, reason }` \| `{ fixed, amount: RupiahCodec >0, reason }` |
| `POST /pos/orders` | req += `lines[i].discount?`, `orderDiscount?`, `discountOverrideToken?: z.jwt()` (`payment` tetap wajib) · res += `order.discounts[]`, `order.payment: … .nullable()` |
| `OrderPaidV1Schema` | `payments: …min(0)`, `discountTotal: RupiahCodec.optional()` |
| Galat | `DISCOUNT_OVERRIDE_REQUIRED: 403 { limitBp }` · `DISCOUNT_EXCEEDS_BASE: 422` (+ `OVERRIDE_TOKEN_*` CORE_IAM-011) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.order_discount (migrasi baru, RLS + FORCE, `app` SELECT/INSERT, FK komposit ke `order` & opsional `order_line`) · pos.order, order_line | tulis | outlet |
| iam.pin_override_grant (lewat facade `consumeOverride`), iam.role (lewat facade) · platform.audit_log, outbox_event, idempotency_record | tulis / baca | outlet / tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±280 non-test) | Migrasi `order_discount` + RLS/GRANT, kontrak diskon + `OrderPaid@1`, hitung diskon & batas, panggil facade IAM, komplimen, audit, test AC1–5 | `apps/api/drizzle/`, `packages/contracts/src/{pos,common,events}/`, `apps/api/src/modules/core-pos/`, `platform/audit/actions.ts` |
| FE · PR 2 (±290 non-test) | Sheet diskon, dialog atasan + PIN, pratinjau, tangani 403/401 + kunci baru, nota, MSW, test AC6 | `apps/staff/src/features/order/`, `features/auth/`, `mocks/`, `e2e/` |
| QA · DevOps | QA: manipulasi batas/rasio, replay token, lintas tenant · DevOps: — | `tests/security/` |

**Riset:** Moka diskon %/Rp per item & nota ([Moka Diskon](https://help.mokapos.com/cara-membuat-mengelola-dan-menghapus-diskon)); Majoo urutan pajak terhadap diskon ([Majoo Pajak](https://majoo.id/panduan-pengguna/detail/325)); DPP PBJT setelah diskon (`[S1]` `docs/processes/README.md`).
**Di luar scope:** promo/voucher/poin (`MOD_CRM`, F2), diskon open bill (F1-POS-3/4), diskon offline (F1-OFF), larangan menumpuk item+nota.
