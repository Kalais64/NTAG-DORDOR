# CORE_POS-008 — Diskon manual per item & per nota + izin & batas diskon per peran
**Modul:** CORE_POS + CORE_IAM (CLI C3, PIN override, batas peran, registry izin) · **BP:** BP-01.S5, BP-04.S4–S6; BR-01-6, BR-04-3/4/5/10/12/16 · **Backlog:** F1-POS-2 + sisa G1-11 C3 (P1) · **Estimasi:** ≤1 hari agen · **Status:** Draft
**Dependensi:** CORE_POS-001 (`computeOrderTotals`), CORE_POS-002/003, CORE_POS-005 (`scBase`), CORE_POS-007 (baris bermodifier, `expectedTotal`), CORE_IAM-001/002 (lockout/blokir/throttle PIN, registry izin), CORE_IAM-004 (`forOperator`, pola CLI), PLATFORM-011 · **Dibutuhkan oleh:** F1-POS-6/7 (pola `POST /auth/pin-override` dipakai ulang void/refund), F1-REP, G1-10
**Konteks (≤5):** `CLAUDE.md`, `BP-04` (BR-04-3/4/5/16), `ERD.md` §3–5, `CORE_POS-001.md`/`005.md`, `PLATFORM-010.md`.

**User story:** Sebagai kasir, saya dapat memberi diskon persen, nominal, atau komplimen per item maupun per nota dengan alasan tercatat dan persetujuan PIN atasan bila melewati batas peran saya, agar potongan harga terkendali, teraudit, dan perhitungan pajak/SC tetap benar sesuai setelan outlet.

## Aturan
- **Izin & batas diskon per peran (sisa G1-11 C3, CLI operator):** `core-pos` mendaftarkan izin `pos.discount.override` di
  `PERMISSION` & `MODULE_DEFAULT_PERMISSIONS` (bawaan **Owner & Manager**, BR-04-5). `POST /auth/pin` menambah
  `user.manualDiscountLimitBp` (`0..10000`, dari `iam.role.manual_discount_limit_bp`; default Owner/Manager `10000`, peran lain
  `0`, ERD §5). CLI memakai `--tenant-code` + `forOperator` + `pg_advisory_xact_lock('platform-cli' + tenant_id)` + `--note`
  wajib `singleLineText(200)` (pola `PLATFORM-010`): `role:list`, `role:set-discount-limit --role <code> --limit-bp <0..10000>`,
  `role:grant-permission`, `role:revoke-permission`. Peran `owner` tidak boleh dicabut izinnya → exit 1 `OWNER_ROLE_IMMUTABLE`
  + audit `rejected`; izin wajib terdaftar di registry; pencabutan tidak menghapus `role_default_grant` (`syncSystemRoles`
  tidak mengembalikannya). Mutasi diaudit `iam.role.discount_limit_update`, `iam.role.permission_grant/revoke` (before/after).
- **Diskon & alasan wajib:** maks 1 diskon manual per baris (`lines[i].discount?`) dan 1 per nota (`orderDiscount?`):
  `{ type: 'percent', valueBp: 1..10000, reason }` atau `{ type: 'fixed', amount: Rupiah >0, reason }`. Setiap diskon **wajib**
  `reason: singleLineText(200, 3)` (min 3 karakter setelah trim, tanpa karakter kontrol/baris baru). Persen dihitung server
  `roundHalfUp(base × valueBp, 10000)` dari bruto resmi; `fixed` > bruto baris / `Σ(bruto − diskon item)` → 422
  `DISCOUNT_EXCEEDS_BASE`. Komplimen = 100% (`valueBp: 10000` atau `fixed = base`) + alasan wajib.
- **Urutan pajak/SC & pembulatan per nota:** memakai `computeOrderTotals` + `applyCashRounding` (`CORE_POS-001`) dengan setelan
  outlet (`CORE_POS-005`): diskon item dulu → diskon nota pro-rata ke net baris (sisa ke pecahan terbesar, seri → `lineNo`
  terkecil); diskon selalu mengurangi DPP PB1; dasar SC mengikuti `scBase` (`after_discount` default atau `before_discount`,
  tanpa porsi PB1; `G = 0 → SC = 0`); pembulatan SC/PB1 **sekali per nota**; pembulatan tunai hanya tender tunai tanpa
  mengubah SC/PB1 (total > 0 di bawah kelipatan tidak jadi 0, BR-04-16).
- **Komplimen 100% (`grandTotal = 0`):** saat `netTotal = 0`, `serviceCharge = 0`, `tax = 0`, `rounding = 0`, `grandTotal = 0`,
  `paid = 0`; order `paid` **tanpa baris `pos.payment`** (`payment_money_ck: amount > 0` tetap utuh). Request menerima `payment`
  kosong atau `{ kind: 'cash', tendered: 0 }` (`tendered > 0` → 400 `VALIDATION`); respons `order.payment: null`;
  `OrderPaid@1` membawa `payments: []` (`min(0)`).
- **Cek batas peran (`bigint` eksak):** server membaca `CoreIam.manualDiscountLimitBp(tx, userId, outletId)` dari DB (bukan
  dari klien/JWT). Lolos tanpa override **hanya jika** setiap baris `itemDiscount × 10000n ≤ lineGross × limitBp` **dan** total
  `discountTotal × 10000n ≤ grossTotal × limitBp`. Melampaui tanpa `discountOverrideToken` → 403 `DISCOUNT_OVERRIDE_REQUIRED`.
- **PIN override (`POST /auth/pin-override`, `core-iam`, Bearer PIN):** menerima `{ approverUserId: EntityIdSchema, pin:
  /^\d{6}$/, permission: 'pos.discount.override' }`. Memakai jalur verifikasi, lockout, blokir beruntun, dan throttle perangkat
  yang **sama** dengan `CORE_IAM-001/002` di transaksi `core-iam` sendiri (anti brute-force; tidak rollback oleh galat order).
  Cek approver `active`, ditugaskan di outlet token, memegang `permission` (gagal → 403 `FORBIDDEN`/`USER_NOT_IN_OUTLET` +
  audit `rejected`). Sukses → audit `auth.pin_override_granted` + `overrideToken` JWT **2 menit** (konstanta ERD §5) berklaim
  `{ typ: 'pin_override', jti, sub: approverUserId, tid, oid, did, actor: cashierUserId, perm }`. Saat `POST /pos/orders`,
  `CoreIam.verifyOverrideToken` cek tanda tangan, `exp`, ikatan `(tid, oid, did, actor, perm)`, plus status `active` & izin
  approver terbaru (anti-TOCTOU). `jti` disimpan di `pos.order.discount_override_jti` (`UNIQUE(tenant_id, discount_override_jti)`)
  → anti-replay (termasuk 2 order paralel → 401 `OVERRIDE_TOKEN_USED`), namun aman diretry bila order gagal sebelum commit
  (`INSUFFICIENT_TENDER`/`PRICE_CHANGED`) atau replay idempotensi.
- **Audit, perangkat & modul:** tiap diskon tersimpan di `pos.order_discount` (append-only, `app` SELECT/INSERT saja, FK
  komposit ke `order` & opsional `order_line`). Satu audit `pos.discount.apply` per order berdiskon (`actor_user_id`,
  `approved_by`, `reason`, `after`). Android & iPad identik (sheet diskon + dialog PIN 6 digit kirim otomatis, preset alasan +
  ketik bebas, target ketuk ≥44 px); MOD_CRM nonaktif tidak menghalangi diskon manual (BR-04-5); saat offline diskon override
  tidak bisa diverifikasi & Bayar nonaktif hingga F1-OFF.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **CLI C3.** **Given** tenant `KOPA` (kasir 0%, Manager punya `pos.discount.override`) **When** `role:set-discount-limit --role cashier --limit-bp 1000 --note "…"` **Then** exit 0, `manual_discount_limit_bp = 1000`, audit `iam.role.discount_limit_update`; `role:revoke-permission --role manager --permission pos.discount.override` → dicabut + audit, `syncSystemRoles` tidak mengembalikannya; cabut izin `owner` → exit 1 `OWNER_ROLE_IMMUTABLE` + audit `rejected`; `--note` kosong/baris baru atau `--limit-bp 10001` → exit 2 tanpa audit | `cli.role.discount-limit`, `cli.role.permissions` |
| AC2 | **Pajak/SC, `scBase`, komplimen.** **Given** angka CORE_POS-001 (32k+38k, diskon nota 10k) **When** `scBase=after_discount` (E-2) → SC 3.000, PB1 6.300, total 69.300; `scBase=before_discount` (E-3) → SC 3.500, PB1 6.350, total 69.850; include + `before_discount` (I-5, 30k+25k, diskon 5.5k) → total 52.250; diskon item 10% + nota Rp5.000 + pembulatan tunai 500 → SC/PB1 tetap; komplimen 100% (I-8) → 201 `grandTotal: 0`, `payment: null`, 0 baris `pos.payment`, `OrderPaid.payments: []` (`tendered > 0` → 400). Baris `order_discount` + 1 audit `pos.discount.apply` tersimpan; replay idempotensi tidak menggandakan order/audit | `order-discount.pricing-scbase`, `order-discount.complimentary` |
| AC3 | **Batas peran & alasan.** **Given** Sari (kasir, 0%) **When** diskon 5% tanpa override → 403 `DISCOUNT_OVERRIDE_REQUIRED { limitBp: 0 }`; setelah batas kasir 10% (AC1), diskon item 10% tanpa override → 201 (`approved_by` null); diskon 1 item 15% (walau rata-rata nota 7,5%) atau item 10% + nota 5% (14,5%) tanpa override → 403 `DISCOUNT_OVERRIDE_REQUIRED`; `reason` kosong, `"ok"`, atau memuat `\n` → 400 `VALIDATION`; `fixed` > bruto/net → 422 `DISCOUNT_EXCEEDS_BASE` | `order-discount.limits-and-validation` |
| AC4 | **PIN override & anti-replay.** **Given** Sari butuh override 25% **When** `POST /auth/pin-override` PIN Mila (Manager) → 200 `{ overrideToken }` + audit `auth.pin_override_granted` → `POST /pos/orders` 201 (`approved_by = Mila`). **When** token sama dipakai order kedua atau 2 order paralel → tepat satu 201, lainnya 401 `OVERRIDE_TOKEN_USED`; token >2 mnt → 401; izin Mila dicabut sebelum Bayar → 403; salah PIN Mila 5× di `/auth/pin-override` → 423 `PIN_LOCKED` (ter-commit) + throttle perangkat naik; Bima (tanpa izin) → 403 | `pin-override.authz-lockout`, `order-discount.override-replay` |
| AC5 | **Isolasi tenant & RLS.** **Given** tenant A & B **When** CLI `--tenant-code KOPA` ubah batas kasir → peran B tetap; `POST /auth/pin-override` di perangkat A memakai `approverUserId` B → 401 `INVALID_CREDENTIALS` (hitungan B tetap 0); `overrideToken` perangkat/kasir/tenant lain → 401; `withTenant(B)` membaca `pos.order_discount` A → 0 baris; `app` UPDATE/DELETE `pos.order_discount` → ditolak | `order-discount.tenant-isolation` |
| AC6 | **FE Android & iPad.** **Given** layar kasir (MSW & API nyata) **When** kasir memberi diskon item/nota (% / Rp / Komplimen) + preset/isian alasan **Then** pratinjau total/SC/PB1 berubah <100 ms mengikuti `scBase`; melewati `manualDiscountLimitBp` membuka dialog pilih atasan + PIN 6 digit (kirim otomatis); nota sukses menampilkan rincian diskon & total hemat; komplimen Rp0 lunas tanpa uang tunai; lulus di `Galaxy Tab S4 landscape` dan `iPad (gen 7) landscape` (target ≥44 px) | `cashier.discount-override`, `e2e/pos-order-discount.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/{iam,pos,common}/`)
| Bagian | Bentuk (Zod) |
|---|---|
| `PERMISSION` & `/auth/pin` | `posDiscountOverride: 'pos.discount.override'` (Owner/Manager) · respons `user` += `manualDiscountLimitBp: z.int().min(0).max(10000)` |
| `POST /auth/pin-override` · Bearer PIN | req strict `{ approverUserId: EntityIdSchema, pin: /^\d{6}$/, permission: z.enum(['pos.discount.override']) }` → 200 `{ overrideToken: z.jwt(), expiresIn: 120, approver: { id, displayName } }` · 401/403/423/429 |
| `ManualDiscountInputSchema` (strict) | discriminatedUnion `type`: `{ type: 'percent', valueBp: int 1..10000, reason: singleLineText(200, 3) }` \| `{ type: 'fixed', amount: RupiahCodec >0, reason: singleLineText(200, 3) }` |
| `POST /pos/orders` (perluasan) | req: `lines[i].discount?`, `orderDiscount?`, `discountOverrideToken?: z.jwt()`, `payment?` (kosong/`tendered: 0` bila `grandTotal = 0`) · res: `order.discounts[]`, `order.payment: Payment \| null` · `OrderPaidV1.payments`: `.min(0)` |
| Galat (`common/http.ts`) | `DISCOUNT_OVERRIDE_REQUIRED: 403 { limitBp }` · `DISCOUNT_EXCEEDS_BASE: 422` · `OVERRIDE_TOKEN_USED: 401` · `OVERRIDE_TOKEN_INVALID: 401` |
| CLI C3 (`cli.js`) & `CoreIam` | CLI: `role:{list,set-discount-limit,grant-permission,revoke-permission}` · Facade: `manualDiscountLimitBp(tx, userId, outletId)`, `verifyOverrideToken(tx, token, ctx)` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.order_discount (migrasi baru, RLS + FORCE, `app` SELECT/INSERT saja, FK komposit ke `order` & opsional `order_line`) · pos.order (+ `discount_override_jti uuid?`, `UNIQUE(tenant_id, discount_override_jti)`) | tulis (insert saja) | outlet |
| iam.role (`manual_discount_limit_bp`), iam.role_permission (CLI C3), iam.role_default_grant, iam.user, pin_device_throttle | baca / tulis | tenant / outlet |
| platform.audit_log (`pos.discount.apply`, `auth.pin_override_granted`, `iam.role.discount_limit_update`, `iam.role.permission_grant/revoke`) | tulis | tenant (+outlet) |

## Pembagian tugas (BE 2 PR bertumpuk agar tiap PR ≤±400 baris, M4)
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1/2 (±260 non-test) | Izin `pos.discount.override` (kontrak + registry core-pos + test registry), `manualDiscountLimitBp` di `/auth/pin` & `CoreIam`, `POST /auth/pin-override` + `verifyOverrideToken`, CLI C3 `role:*` + audit, test AC1, AC4 (PIN), AC5 (IAM) | `packages/contracts/src/{iam,common}/`, `apps/api/src/modules/core-iam/`, `apps/api/src/modules/core-pos/domain/default-permissions.ts`, `apps/api/src/platform/audit/actions.ts`, `apps/api/src/cli.ts`, `apps/api/src/permission-registry.test.ts` |
| BE · PR 2/2 (±270 non-test, base PR 1/2) | Migrasi `pos.order_discount` + `pos.order.discount_override_jti` + RLS/GRANT, kontrak diskon `POST /pos/orders` + `OrderPaid.payments.min(0)`, hitung diskon + cek batas + `verifyOverrideToken` + komplimen Rp0 + audit `pos.discount.apply`, test AC2–5 | `apps/api/drizzle/`, `packages/contracts/src/pos/`, `apps/api/src/modules/core-pos/`, `apps/api/src/platform/audit/actions.ts` |
| FE · PR 3 (±290 non-test) | Sheet diskon item & nota (% / Rp / Komplimen + preset & alasan), dialog PIN override, pratinjau pajak/SC (`scBase`), tampilan diskon & komplimen di keranjang & nota, MSW, test AC6 | `apps/staff/src/features/order/`, `apps/staff/src/features/auth/`, `apps/staff/src/mocks/`, `apps/staff/e2e/` |
| DevOps · QA | Runbook CLI `role:*` (`infra/home-server/README.md`) · uji keamanan brute-force/replay override, manipulasi batas & lintas tenant (`tests/security/`) | `infra/`, `tests/security/` |

**Riset pesaing & dasar.** Moka menyediakan diskon %/Rp per item & per nota dengan **PIN Access** *Apply Discounts to Bills and Items* ([Moka Diskon](https://help.mokapos.com/cara-membuat-mengelola-dan-menghapus-diskon), [Moka PIN Access](https://help.mokapos.com/cara-mengatur-pin-untuk-akses-karyawan)); Majoo memakai otorisasi PIN atasan untuk komplimen/diskon khusus serta pengaturan urutan pajak terhadap diskon ([Majoo Otorisasi Komplimen](https://majoo.id/panduan-pengguna/detail/306), [Majoo Pajak](https://majoo.id/panduan-pengguna/detail/325)); ESB & Pawoon memisahkan hak akses diskon/komplimen berdasarkan peran & otorisasi supervisor ([ESB Master Menu](https://www.esb.id/en/inspirasi/cara-menyiapkan-master-menu), [Pawoon Fitur Produk](https://www.pawoon-helpcenter.com/id/fitur-produk)). DPP PBJT setelah diskon mengikuti Bapenda DKI (`[S1]` `docs/processes/README.md`).

**Di luar scope:** promo otomatis/voucher/poin (`MOD_CRM`, Fase 2), UI editor peran backoffice (B12), diskon open bill tersimpan (F1-POS-3/4), diskon offline (F1-OFF), larangan menumpuk diskon item+nota (batas peran mengecek keduanya).
