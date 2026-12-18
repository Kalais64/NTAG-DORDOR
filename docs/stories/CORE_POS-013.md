# CORE_POS-013 — Open bill: tambah item & lunasi (tunai, diskon, lintas perangkat)
**Modul:** CORE_POS (+ baca facade `CoreCatalog.variantsForSale`/`resolveModifiers`, `CoreShift.currentShift`, `CoreIam.outletClock`) · **BP:** BP-04.S1, S3–S6; BP-05.S1; BR-03-2/8, BR-04-1/2/3/10/12, BR-05-3, BR-09-3 · **Backlog:** F1-POS-4 (open bill 2/2, P1) · **Estimasi:** ≤1 hari agen (BE 1 PR + FE 1 PR) · **Status:** Ready (PM + supervisor APPROVED, PR #111)
**Dependensi:** CORE_POS-009 (open bill, `order.version`, `GET /pos/orders/:orderId`), CORE_POS-007 (modifier + `expectedTotal`), CORE_POS-008 (diskon manual per baris/nota + `discountOverrideToken`; endpoint `/auth/pin-override` & `consumeOverride` milik CORE_IAM-012), CORE_SHIFT-001 (`currentShift`), **CORE_POS-010** (`OrderPaymentInputSchema` tunai/non-tunai, izin `pos.payment.non_cash`) · **Dibutuhkan oleh:** F1-KDS, F1-SH, F1-REP
**Urutan merge:** BE — PR 0 CORE_POS-010 → {CORE_POS-010 PR 1 ∥ 009} → **013**. FE — 010 → 009 → **013** → 011 → 012.
**Konteks (≤5):** `BP-04` (BR-04-1/2/3), `ERD.md` §3–5, `CORE_POS-008.md`, `CORE_POS-009.md`.

**User story:** Sebagai pelayan atau kasir, saya dapat menambah item ke open bill pada kunjungan yang sama lalu melunasinya di perangkat mana pun saat pelanggan selesai, agar pesanan tambahan langsung ke produksi dan pembayaran tetap terkendali.

## Aturan
- **DILARANG offline (ADR-003 #1/#14):** `add-lines` dan `pay` open bill **wajib online**, tidak pernah masuk antrean Dexie; offline → tombol "Tambah Item" & "Lunasi" nonaktif + *"Open bill butuh koneksi internet"*. Token `pos.sync` → 403.
- **Tambah item (`POST /pos/orders/:orderId/lines`, `Idempotency-Key` UUIDv7, scope `pos.order.add_lines`, izin `pos.order.create`, tanpa syarat shift BR-03-2):** kunci `pos.order FOR UPDATE`, cek `status = 'open'` (409 `ORDER_NOT_OPEN`) dan `version` (409 `VERSION_CONFLICT { current }`). Baris baru dihitung dari katalog kini (BR-02-4; baris lama tetap snapshot-nya), `expectedTotal?` (409 `PRICE_CHANGED`). `line_no = max + 1`, `submitted_at = now`, total dihitung ulang atas semua baris `active` memakai **tax snapshot asli order**, `version + 1`. `OrderSubmitted@1` **hanya untuk baris baru** (BR-05-3: tiket baru di KDS).
- **Lunasi (`POST /pos/orders/:orderId/pay`, `Idempotency-Key` UUIDv7, scope `pos.order.pay`):** **wajib** shift `open` perangkat (`CoreShift.currentShift` → 409 `NO_OPEN_SHIFT`) + izin `pos.payment.cash` (tunai) atau `pos.payment.non_cash` (non-tunai); `payment` = `OrderPaymentInputSchema` CORE_POS-010 dengan aturan non-tunai yang sama (metode aktif outlet, referensi, tanpa pembulatan, `delivery` tidak berlaku untuk open bill); komplimen Rp0 mengikuti CORE_POS-008. Kunci order, cek `status = 'open'`, `version`, ≥1 baris `active` (0 → 422 `ORDER_HAS_NO_ACTIVE_LINES`). Diskon per baris (`lineDiscounts?: [{ orderLineId, discount }]`) & nota (`orderDiscount?`) dengan aturan penuh CORE_POS-008 (batas peran, `discountOverrideToken` sekali pakai lewat `CoreIam.consumeOverride`, komplimen). **Tax snapshot asli order** + `applyCashRounding` bila tunai, semua uang Rupiah bigint. Saat lunas: `payment.shift_id` = shift pelunasan, `order.business_date` = `shift.business_date` (BR-09-3), `paid_at = now`, order → `paid`, `version + 1`, `OrderPaid@2` (CORE_POS-008) tanpa `OrderSubmitted` ulang; payment & diskon append-only.
- **Perangkat & modul:** Android Chrome & iPad Safari identik (≥44 px); `MOD_TABLE_QR`/`MOD_KDS`/`MOD_CRM` nonaktif tidak menghalangi.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Tambah item dengan snapshot pajak.** **Given** open bill "Meja 4" (CORE_POS-009, `version: 1`, pajak v1) **When** pajak A·SNP diubah ke v2, harga Oat naik, lalu Dika (Pelayan, tanpa shift) `POST .../lines` `version: 1` + 1× Croissant **Then** 200 `version: 2`, baris 1 tetap harga lama, baris 2 harga baru, total memakai **tax snapshot v1**, `OrderSubmitted@1` baru **hanya** memuat baris 2; replay `Idempotency-Key` → 200 `Idempotent-Replayed: true` | `open-bill.add-lines` |
| AC2 | **Lunasi lintas perangkat + diskon + pembulatan.** **Given** bill AC1 **When** Sari (Kasir, shift open di K1) `POST .../pay` `version: 2`, diskon nota 10% + `discountOverrideToken`, tunai `tendered` **Then** 200 `status: 'paid'`, `payment.shiftId = K1`, `order.businessDate = shift.businessDate`, pembulatan tunai di akhir, 1 `OrderPaid@2` (tanpa `OrderSubmitted` baru); komplimen 100% → `paid` tanpa `pos.payment`; replay → 200 `Idempotent-Replayed: true`. **When** bill lain dilunasi `edc` (`requiresReference: false`) → 200 `paid`, `rounding: 0`, `payment.tendered: null`; `qris_static` tanpa ref → 422 `PAYMENT_REFERENCE_REQUIRED` | `open-bill.pay`, `open-bill.pay-non-cash` |
| AC3 | **Konkurensi & penolakan.** `pay` tanpa shift open → 409 `NO_OPEN_SHIFT`; Pelayan melunasi tunai → 403; `add-lines` ∥ `pay` paralel dengan `version: 2` → satu 200, satu 409 `VERSION_CONFLICT { current }`; `add-lines`/`pay` pada order `paid` → 409 `ORDER_NOT_OPEN`; `tendered` < total → 422 `INSUFFICIENT_TENDER`; token `pos.sync` → 403 | `open-bill.pay-guards` |
| AC4 | **Isolasi tenant & outlet.** **Given** bill A·SNP **When** perangkat A·KMG atau tenant B memanggil `POST .../lines` / `POST .../pay` dengan `orderId` A·SNP **Then** 404 `NOT_FOUND` tanpa tulisan payment/outbox; `lineDiscounts[].orderLineId` milik order lain → 404 | `open-bill.pay-tenant-isolation` |
| AC5 | **FE Android & iPad + offline.** **Given** detail open bill (MSW & API nyata) **When** tambah item → lunasi tunai dengan diskon (dialog PIN atasan CORE_POS-008 bila lewat batas) **Then** bill hilang dari tab Open Bill + struk tampil; 409 `VERSION_CONFLICT` memuat ulang detail; offline → tombol nonaktif + alasan; lulus di `Galaxy Tab S4 landscape` & `iPad (gen 7) landscape` | `cashier.open-bill-pay`, `e2e/pos-open-bill-pay.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/pos/open-bill.ts`) · Bearer PIN
| Endpoint | Request (Zod strict) | Respons |
|---|---|---|
| `POST /pos/orders/:orderId/lines` · `pos.order.create` · `Idempotency-Key` | `{ version: int ≥1, lines: [LineInput] (1–100), expectedTotal?: RupiahCodec }` | 200 `{ order: OrderDetail }` · 404 · 409 `ORDER_NOT_OPEN` / `VERSION_CONFLICT` / `PRICE_CHANGED` |
| `POST /pos/orders/:orderId/pay` · `pos.payment.cash` (non-tunai `pos.payment.non_cash`, CORE_POS-010) · `Idempotency-Key` | `{ version: int ≥1, lineDiscounts?: [{ orderLineId, discount }], orderDiscount?, discountOverrideToken?: z.jwt(), expectedTotal?, payment?: OrderPaymentInputSchema }` (CORE_POS-010) | 200 `{ order: OrderDetail }` · 401 `OVERRIDE_TOKEN_*` · 403 · 404 · 409 `NO_OPEN_SHIFT` / `ORDER_NOT_OPEN` / `VERSION_CONFLICT` / `PRICE_CHANGED` · 422 `ORDER_HAS_NO_ACTIVE_LINES` / `INSUFFICIENT_TENDER` |
| Galat baru (`common/http.ts`) | `ORDER_HAS_NO_ACTIVE_LINES: 422` | — |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.order (`version`, `status open → paid`, `business_date`), pos.order_line, pos.order_line_modifier, pos.order_discount, pos.payment (append-only) | baca / tulis (`app` tanpa DELETE), tanpa migrasi baru | outlet |
| platform.idempotency_record, outbox_event, audit_log (`pos.discount.apply`) · shift.shift · catalog.* · iam.pin_override_grant (lewat `CoreIam.consumeOverride`) | baca / tulis lewat facade | tenant / outlet |

## Pembagian tugas (M4: ≤±400 non-test per PR)
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±260 non-test, base chore setelah BE CORE_POS-009 & BE CORE_POS-010 merge) | `add-lines` (kunci baris, `version`, `OrderSubmitted` baris baru) + `pay` (diskon CORE_POS-008, tunai/non-tunai lewat validasi pembayaran CORE_POS-010, shift pelunasan, `OrderPaid@2`), test AC1–4 | `packages/contracts/src/{pos,common}/`, `apps/api/src/modules/core-pos/` |
| FE · PR 2 (±240 non-test, setelah FE CORE_POS-009) | Alur tambah item & lunasi open bill (diskon, pemilih metode bayar CORE_POS-010, 409 `VERSION_CONFLICT`), MSW, test AC5 & E2E | `apps/staff/src/features/order/`, `apps/staff/src/mocks/`, `apps/staff/e2e/` |
| QA · DevOps | QA: race `add-lines` vs `pay`, replay `discountOverrideToken`, pelayan memanggil `pay` (`tests/security/`) · DevOps: — | `tests/security/` |

**Riset.** Moka *Billing List* menambah item & melunasi bill tersimpan ([Moka POS](https://help.mokapos.com/materi-8-menggunakan-aplikasi-moka)); Majoo melunasi order dari *Daftar Order* ([Majoo](https://majoo.id/panduan-pengguna/detail/56)). Satu tiket per kiriman tambahan mengikuti BR-05-3; omzet diakui saat lunas (BR-09-3).

**Di luar scope:** void (CORE_POS-011), split tender (P21), pisah/gabung bill (P22), cetak pre-bill (G1-10).
