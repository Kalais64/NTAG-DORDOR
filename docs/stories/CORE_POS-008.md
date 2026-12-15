# CORE_POS-008 — Diskon manual per item & per nota (persen, nominal, komplimen) dengan batas peran
**Modul:** CORE_POS (+ facade `CoreIam`) · **BP:** BP-04.S4–S6; BR-04-3/4/5/10/12/16 · **Backlog:** F1-POS-2 (P1) · **Estimasi:** 1 hari agen · **Status:** Ready (seri setelah CORE_POS-007)
**Dependensi:** CORE_IAM-011 (`manualDiscountLimitBp`, `canOverrideDiscount`), CORE_IAM-012 (`/auth/pin-override`, `verifyOverride`/`consumeOverride`), CORE_POS-007 (baris bermodifier, `expectedTotal`, `PRICE_CHANGED`), CORE_POS-001/005 (`computeOrderTotals`, `scBase`) · **Dibutuhkan oleh:** F1-REP, G1-10, F1-OFF
**Konteks (≤5):** `CLAUDE.md`, `BP-04` (BR-04-3/4/5/16), `ERD.md` §4–5, `CORE_IAM-012.md`, `CORE_POS-007.md`.

**User story:** Sebagai kasir, saya memberi diskon persen, nominal, atau komplimen per item maupun per nota dengan alasan tercatat
dan PIN atasan bila melewati batas peran saya, agar potongan terkendali, teraudit, dan pajak/SC tetap benar sesuai setelan outlet.

## Aturan
- **Input:** maks 1 diskon per baris (`lines[i].discount?`) dan 1 per nota (`orderDiscount?`): `{ type: 'percent', valueBp:
  1..10000, reason }` atau `{ type: 'fixed', amount: Rupiah >0, reason }`; `reason` wajib `singleLineText(200, 3)`. Preset alasan di FE
  = default ERD §5 (setelan ditunda), kasir tetap boleh mengetik.
- **Persen → Rupiah dibulatkan ke bawah:** fungsi murni `percentDiscount(base, valueBp) = floor(base × valueBp / 10000)` di
  `packages/contracts/src/pos/pricing/` (satu sumber untuk pratinjau FE & BE). Dasar item = bruto baris; dasar nota = `Σ(lineGross −
  itemDiscount)`. `fixed` > dasar → 422 `ITEM_DISCOUNT_EXCEEDS_GROSS` (item) / `ORDER_DISCOUNT_EXCEEDS_NET` (nota) — kode yang sudah
  ada di `PRICING_ERROR`, didaftarkan di `ERROR_STATUS`. Komplimen = 100% (`valueBp: 10000` atau `fixed` = dasar) + alasan.
- **Urutan tetap (CORE_POS-001/005):** diskon item → diskon nota pro-rata ke net baris (sisa ke pecahan terbesar, seri → `lineNo`
  terkecil) → SC (`scBase`) → PB1 (DPP setelah diskon) → pembulatan SC/PB1 **sekali per nota** → pembulatan tunai (BR-04-16).
- **Batas peran (dari DB, bukan token):** `limit = CoreIam.manualDiscountLimitBp(tx, userId, outletId)`. Lolos tanpa override bila
  setiap diskon `percent` memenuhi `valueBp ≤ limit` (persen, bukan Rupiah hasil pembulatan), setiap `fixed` memenuhi `amount × 10000
  ≤ dasar × limit`, **dan** gabungan `discountTotal × 10000 ≤ grossTotal × limit` (floor menjamin pembulatan tidak membuat lewat
  batas). Selain itu tanpa token → 403 `DISCOUNT_OVERRIDE_REQUIRED { limitBp }`. Dengan `discountOverrideToken`: `verifyOverride` →
  cek sama terhadap `effectiveMaxBp`; lewat → 403 `{ limitBp: effectiveMaxBp }`; lolos → `consumeOverride(tx, token, ctx,
  'order:<id>')` di transaksi order (`OVERRIDE_TOKEN_USED` / `OVERRIDE_TOKEN_INVALID` sesuai CORE_IAM-012), `approved_by` = approver.
  Diskon dalam batas sendiri tidak mengonsumsi token yang ikut terkirim.
- **Pembulatan tunai tidak pernah menagih 0 (BR-04-16):** `applyCashRounding` (`pricing/compute.ts`) mengembalikan `rounding = 0`
  bila `total > 0` dan kelipatan ke bawahnya = 0 (total Rp300, kelipatan 500 → ditagih 300). Invarian `total > 0 ⇒ payable > 0`,
  jadi `payable = 0` hanya bila `total = 0`; jalur `TOTAL_ZERO` (`cash-order.ts:74`) tidak lagi terpicu oleh pembulatan.
- **Komplimen seluruh nota = `total` sebelum pembulatan tunai = 0 dan `discountTotal > 0`** (tidak didefinisikan dari `payable`).
  Total 0 tanpa diskon (produk Rp0) tetap 400 `VALIDATION` (`OrderAmountError`) — `cash-order.test.ts:87` berlaku tanpa diubah.
- **Komplimen & setelan SC:** setelan outlet selalu dihormati. Komplimen sebagian dengan `sc_base = before_discount` → SC dari bruto
  tetap ditagih, PB1 atas net + SC, dibayar tunai biasa. **Tanpa baris `pos.payment` hanya untuk komplimen seluruh nota** (G = 0 →
  SC 0, BP-04 & CORE_POS-001 I-8); diskon yang menyisakan total > 0 = order biasa dengan 1 baris `payment`. Tidak ada metode bayar
  "komplimen" Rp0 (`payment_money_ck amount > 0`).
- **Satu bentuk request bayar:** `payment: { kind: 'cash', tendered }` tetap wajib (hash idempotensi tidak ambigu). `tendered: 0`
  sah hanya untuk komplimen seluruh nota; komplimen + `tendered > 0` → 400 `VALIDATION`; total > 0 + `tendered: 0` → 422
  `INSUFFICIENT_TENDER`. Komplimen → order `paid`, `grandTotal = paid_total = 0`, respons `order.payment: null`.
- **Event `OrderPaid@2`:** = v1 + `payments.min(0)` + `discountTotal` wajib; `shiftId` tetap wajib (shift terbuka perangkat).
  Mulai story ini core-pos hanya memancarkan v2 untuk semua order lunas. v1 tetap terdaftar di registry; test
  `packages/contracts/src/pos/events.test.ts` untuk v1 tidak diubah.
- **Idempotensi (lanjutan CORE_POS-007):** setelah 403/401 lalu kasir mengambil token baru, body berubah → FE wajib kunci baru
  (aturan FE satu kunci = satu body). 403/401 me-rollback seluruh transaksi sehingga kunci lama tidak punya rekaman idempotensi (tidak
  ada 422 di jalur ini; test tidak mengharapkannya). Replay body sama setelah 201 → respons tersimpan, token tidak dikonsumsi ulang.
- **Audit & data:** tiap diskon → `pos.order_discount` (append-only); satu audit `pos.discount.apply` per order berdiskon
  (`actor`, `approved_by`, `reason`, `after`). Token override tidak masuk audit, log, maupun respons idempotensi tersimpan; token di
  MSW/test dibangun saat runtime. MOD_CRM nonaktif tidak memengaruhi diskon manual (BR-04-5).
- **FE Android & iPad identik:** sheet diskon (% / Rp / Komplimen, preset alasan + ketik), pratinjau <100 ms memakai fungsi pricing
  kontrak; melewati batas membuka dialog pilih atasan (`canOverrideDiscount`, tanpa diri sendiri) + PIN 6 digit kirim otomatis dengan
  `maxDiscountBp` = rasio terbesar (persen apa adanya, nominal/gabungan dibulatkan ke atas); target ketuk ≥44 px.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Pajak/SC & dasar persen.** **Given** angka CORE_POS-001 (32k+38k, SC 5%, PB1 10%, diskon nota 10k) **When** `scBase=after_discount` → SC 3.000, PB1 6.300, total 69.300; `before_discount` → SC 3.500, PB1 6.350, total 69.850; include + `before_discount` (30k+25k, diskon 5.500) → 52.250; 12,5% × 12.500 → 1.562 (floor); diskon item 10% (bruto baris) + nota 10% (Σ net) + pembulatan tunai 500 → SC/PB1 tidak berubah oleh pembulatan; `order_discount` + 1 audit tersimpan, replay tidak menggandakan; `OrderPaid@2` dipancarkan, test v1 lulus tanpa diubah | `order-discount.pricing-scbase`, `pricing.percent-discount` |
| AC2 | **Komplimen.** **When** 32k komplimen + 38k normal, `before_discount` **Then** SC 3.500 (bruto), PB1 4.150, total 45.650 dibayar tunai dengan 1 baris `payment`; `after_discount` → SC 1.900, PB1 3.990, total 43.890. Komplimen seluruh nota + `{cash, tendered: 0}` → 201 `grandTotal 0`, `payment: null`, 0 baris `pos.payment`, `OrderPaid@2` `payments: []` + `discountTotal`; `tendered: 5000` → 400; produk Rp0 tanpa diskon → 400 `VALIDATION` (`cash-order.test.ts:87` lulus); diskon menyisakan total Rp300 + pembulatan ke bawah 500 → 201 ditagih 300 (`rounding 0`), 1 baris `payment`, bukan komplimen | `order-discount.complimentary`, `pricing.cash-rounding-never-zero` |
| AC3 | **Batas & alasan.** **Given** Sari (`kasir`, 0%) **When** diskon 5% tanpa token → 403 `{ limitBp: 0 }`; batas kasir 1250 bp → item 12,5% atas 12.500 → 201 (1.562, `approved_by` null); 1 item 15% atau item 10% + nota 5% dengan batas 10% → 403; `reason` kosong/`"ok"`/memuat `\n` → 400; `fixed` > bruto baris → 422 `ITEM_DISCOUNT_EXCEEDS_GROSS`, > dasar nota → 422 `ORDER_DISCOUNT_EXCEEDS_NET` | `order-discount.limits-and-validation` |
| AC4 | **Override & isolasi.** **Given** token Mila `maxBp 2500` **When** diskon 25% → 201, `approved_by` Mila, grant `consumed_ref = order:<id>`; 30% → 403 `{ limitBp: 2500 }`, token masih bisa dipakai; token sama di order kedua atau 2 order paralel → tepat satu 201, lainnya 401 `OVERRIDE_TOKEN_USED`; `INSUFFICIENT_TENDER`/`PRICE_CHANGED` lalu retry kunci baru → 201; respons tersimpan tidak memuat token. Token perangkat/tenant lain → 401; `withTenant(B)` membaca `order_discount` A → 0 baris; `app` UPDATE/DELETE `order_discount` → ditolak | `order-discount.override`, `order-discount.tenant-isolation` |
| AC5 | **FE.** **Given** layar kasir (MSW & API nyata) **When** diskon item/nota/komplimen + alasan **Then** pratinjau sama dengan server untuk kedua `scBase`; melewati batas → dialog atasan (hanya `canOverrideDiscount`) + PIN; 403/401 → minta ulang + kunci idempotensi baru; nota menampilkan diskon & total hemat; komplimen seluruh nota lunas tanpa uang; offline → Bayar nonaktif; lulus `Galaxy Tab S4 landscape` & `iPad (gen 7) landscape` | `cashier.discount-override`, `e2e/pos-order-discount.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/{pos,common,events}/`)
| Bagian | Bentuk (Zod) |
|---|---|
| `ManualDiscountInputSchema` (strict) · pricing | discriminatedUnion `type`: `{ percent, valueBp: int 1..10000, reason }` \| `{ fixed, amount: RupiahCodec >0, reason }` · `percentDiscount(base, valueBp): Rupiah` (floor) |
| `POST /pos/orders` | req += `lines[i].discount?`, `orderDiscount?`, `discountOverrideToken?: z.jwt()` (`payment` tetap wajib) · res += `order.discounts[]`, `order.payment: … .nullable()` |
| `OrderPaidV2Schema` (`OrderPaid@2`) | `OrderPaidV1Schema` + `payments: …min(0)`, `discountTotal: RupiahCodec` (wajib), `shiftId` tetap; registry `'OrderPaid@2'` (SSE ref `orderId`), `'OrderPaid@1'` tetap |
| Galat | `DISCOUNT_OVERRIDE_REQUIRED: 403 { limitBp }` · `ITEM_DISCOUNT_EXCEEDS_GROSS: 422` · `ORDER_DISCOUNT_EXCEEDS_NET: 422` (+ `OVERRIDE_TOKEN_*` CORE_IAM-012) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.order_discount (migrasi baru, RLS + FORCE, `app` SELECT/INSERT, FK komposit ke `order` & opsional `order_line`) · pos.order, order_line | tulis | outlet |
| iam.pin_override_grant (lewat facade `consumeOverride`), iam.role (lewat facade) · platform.audit_log, outbox_event (`OrderPaid@2`), idempotency_record | tulis / baca | outlet / tenant |

## Pembagian tugas
POS-008 BE/FE mulai setelah PR CORE_POS-007 yang sama merge (seri, base chore). CORE_IAM-011 PR 1 diserialkan di `permission.ts` +
`permission-registry.test.ts` (D2.3).

| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±290 non-test) | Migrasi `order_discount` + RLS/GRANT, kontrak diskon + `percentDiscount` + `OrderPaid@2`, hitung diskon & batas, facade IAM, komplimen, audit, `applyCashRounding` BR-04-16 + test kontrak `total > 0 ⇒ payable > 0`, test AC1–4 | `apps/api/drizzle/`, `packages/contracts/src/{pos,common,events}/`, `apps/api/src/modules/core-pos/`, `platform/audit/actions.ts` |
| FE · PR 2 (±290 non-test) | Sheet diskon, dialog atasan + PIN, pratinjau, tangani 403/401 + kunci baru, nota, MSW, test AC5 | `apps/staff/src/features/order/`, `apps/staff/src/features/auth/`, `apps/staff/mocks/`, `apps/staff/e2e/` |
| QA · DevOps | QA: manipulasi batas/rasio, replay token, lintas tenant · DevOps: — | `tests/security/` |

**Riset:** Moka diskon %/Rp per item & nota ([Moka Diskon](https://help.mokapos.com/cara-membuat-mengelola-dan-menghapus-diskon)); Majoo urutan pajak terhadap diskon ([Majoo Pajak](https://majoo.id/panduan-pengguna/detail/325)); DPP PBJT setelah diskon (`[S1]` `docs/processes/README.md`).
**Di luar scope:** promo/voucher/poin (`MOD_CRM`, F2), diskon open bill (F1-POS-3/4), larangan menumpuk item+nota, editor preset alasan.
Offline → F1-OFF: sampai F1-OFF, Bayar nonaktif saat offline; aturan diskon/override offline diputuskan bersama F1-OFF (ADR-003).
