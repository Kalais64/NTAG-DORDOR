# CORE_IAM-011 — Izin & batas diskon per peran (CLI C3) + PIN override atasan sekali pakai
**Modul:** CORE_IAM (+ registry izin core-pos) · **BP:** BP-01.S5, BP-04.S4; BR-01-6, BR-04-5 · **Backlog:** sisa G1-11 C3 + prasyarat F1-POS-2 (P1) · **Estimasi:** 1,5 hari agen (2 PR BE bertumpuk) · **Status:** Ready
**Dependensi:** PLATFORM-010 (pola CLI operator `--tenant-code` + `forOperator` + advisory lock + `--note`), CORE_IAM-001/002 (verifikasi PIN, lockout, blokir, throttle perangkat, registry izin, `roles:sync`), CORE_IAM-004 (resolver kode tenant), PLATFORM-011 (audit) · **Dibutuhkan oleh:** CORE_POS-008, F1-POS-6/7 (void/refund memakai `pin-override` dengan izin lain)
**Konteks (≤5):** `CLAUDE.md`, `BP-04` (BR-04-5), `ERD.md` §3–5, `CORE_IAM-002.md`, `PLATFORM-010.md`.

**User story:** Sebagai Owner (lewat operator Seduhin) saya mengatur batas diskon & izin override per peran; sebagai kasir saya
meminta atasan memasukkan PIN untuk diskon di atas batas saya, dan persetujuan itu hanya berlaku sekali, singkat, dan untuk batas
yang disetujui.

## Aturan
- **Izin & batas (C3):** `core-pos` mendaftarkan `pos.discount.override` di `PERMISSION` + `MODULE_DEFAULT_PERMISSIONS` (bawaan
  `owner`, `manager`; kode peran dari `default-roles.ts`). `POST /auth/pin` menambah `user.manualDiscountLimitBp` (0..10000, dari
  `iam.role.manual_discount_limit_bp`). `GET /pos/staff` menambah `canOverrideDiscount: boolean` per staf (peran memegang izin di
  outlet perangkat) = sumber dialog "pilih atasan". Facade `CoreIam.manualDiscountLimitBp(tx, userId, outletId)` membaca DB.
- **CLI operator (pola PLATFORM-010):** `role:list`, `role:set-discount-limit --role <kode> --limit-bp <0..10000>`,
  `role:grant-permission`, `role:revoke-permission`; semua `--tenant-code` + `--note` wajib `singleLineText(200)`, satu transaksi
  `withTenant(forOperator)` + `pg_advisory_xact_lock('platform-cli' + tenant_id)`. Peran `owner` tidak dapat dicabut izinnya → exit
  1 `OWNER_ROLE_IMMUTABLE` + audit `rejected`; izin wajib terdaftar di registry; pencabutan tidak menghapus `role_default_grant`
  (`roles:sync` tidak mengembalikannya). Audit `iam.role.discount_limit_update`, `iam.role.permission_grant/revoke` (before/after).
  **Runbook rilis:** tenant yang sudah ada menjalankan `cli.js roles:sync --tenant-code <X> --note "…"` agar izin baru masuk.
- **`POST /auth/pin-override` (Bearer PIN):** `{ approverUserId, pin, permission: 'pos.discount.override', maxDiscountBp: int
  1..10000 }`. Approver = pelaku sendiri → 403 `FORBIDDEN` sebelum cek PIN. PIN diverifikasi lewat jalur, lockout, blokir beruntun,
  dan throttle perangkat yang **sama** dengan CORE_IAM-001/002 di transaksi core-iam sendiri. Lalu approver `active`, ditugaskan di
  outlet token, memegang izin (mis. peran `kasir` → 403 `FORBIDDEN`), dan `maxDiscountBp ≤` batas approver (selain itu 403
  `OVERRIDE_LIMIT_EXCEEDED { limitBp }`); setiap tolak diaudit `rejected`. Sukses → insert `iam.pin_override_grant` + audit
  `auth.pin_override_granted` + JWT `{ typ: 'pin_override', jti, sub: approver, actor, tid, oid, did, perm, maxBp }`, `exp` =
  `expires_at` = sekarang + `auth.pin_override_ttl_seconds` (ERD §5).
- **Konsumsi sekali pakai:** `CoreIam.verifyOverride(tx, token, ctx)` cek tanda tangan, `typ`, `exp`, ikatan `(tid, oid, did, actor,
  perm)` dengan request, approver masih `active` + memegang izin, lalu mengembalikan `{ approverUserId, effectiveMaxBp = min(maxBp,
  batas approver terbaru dari DB) }`. `CoreIam.consumeOverride(tx, token, ctx, ref)` = `UPDATE iam.pin_override_grant SET
  consumed_at = now(), consumed_ref = ref WHERE jti = … AND consumed_at IS NULL AND expires_at > now()` di transaksi pemanggil; 0
  baris → 401 `OVERRIDE_TOKEN_USED`. Rollback pemanggil = grant belum terpakai (aman diretry). Pola sama `account_login_grant`.
- **Pemisahan jenis token:** pemverifikasi access token PIN menolak klaim `typ` apa pun; `verifyOverride` hanya menerima
  `typ = 'pin_override'` (pola `tokens.ts`).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **CLI C3.** **Given** tenant `KOPA` **When** `role:set-discount-limit --role kasir --limit-bp 1000 --note "…"` **Then** exit 0, batas tersimpan, audit `iam.role.discount_limit_update`; `role:revoke-permission --role manager --permission pos.discount.override` → dicabut + audit, `roles:sync` tidak mengembalikannya; cabut izin `owner` → exit 1 `OWNER_ROLE_IMMUTABLE` + audit `rejected`; `--note` kosong/baris baru, `--limit-bp 10001`, izin tak terdaftar → exit 2 tanpa audit | `cli.role.discount-limit`, `cli.role.permissions` |
| AC2 | **Given** Sari (`kasir`, 0%) login PIN **Then** `/auth/pin` `manualDiscountLimitBp: 0`; `GET /pos/staff` → Mila (`manager`) `canOverrideDiscount: true`, Sari & Bima false; setelah AC1 revoke → Mila false | `pin-login.discount-limit`, `pos-staff.can-override` |
| AC3 | **Given** Sari **When** `pin-override` PIN Mila, `maxDiscountBp: 2500` **Then** 200 `{ overrideToken, expiresIn: 120 }`, 1 baris grant, audit granted. `approverUserId = Sari` → 403 `FORBIDDEN`; Bima (`kasir`) → 403; batas Mila diturunkan ke 2000 → 403 `OVERRIDE_LIMIT_EXCEEDED { limitBp: 2000 }`; salah PIN Mila 5× → 423 `PIN_LOCKED` ter-commit + throttle perangkat naik | `pin-override.authz-lockout` |
| AC4 | **Anti-replay.** **Given** token sah **When** `consumeOverride` 2× berurutan, atau 2 transaksi paralel **Then** tepat satu sukses, lainnya 401 `OVERRIDE_TOKEN_USED`; transaksi pertama rollback → token masih bisa dipakai; lewat TTL → 401 `OVERRIDE_TOKEN_INVALID`; izin Mila dicabut atau batasnya turun ke 1000 sebelum dipakai → 403 / `effectiveMaxBp = 1000` | `pin-override.consume` |
| AC5 | **Kebingungan jenis token.** **When** override token dipakai sebagai `Authorization: Bearer` → 401 `UNAUTHENTICATED`; access token PIN dipakai sebagai override token → 401 `OVERRIDE_TOKEN_INVALID`; token perangkat/kasir/izin lain (`did`/`actor`/`perm` beda) → 401 | `pin-override.token-confusion` |
| AC6 | **Isolasi tenant & RLS.** CLI `--tenant-code KOPA` tidak mengubah peran B; `pin-override` di perangkat A dengan `approverUserId` B → 401 `INVALID_CREDENTIALS` (hitungan B tetap 0); `withTenant(B)` membaca grant A → 0 baris; `app` DELETE grant atau UPDATE kolom selain `consumed_at`/`consumed_ref` → ditolak | `pin-override.tenant-isolation` |

## Sketsa kontrak (`packages/contracts/src/{iam,common}/`) & data
| Bagian | Bentuk |
|---|---|
| `PERMISSION` · `/auth/pin` · `/pos/staff` | `posDiscountOverride` · `user.manualDiscountLimitBp: z.int().min(0).max(10000)` · `staff[i].canOverrideDiscount: z.boolean()` |
| `POST /auth/pin-override` | req strict `{ approverUserId: EntityIdSchema, pin: /^\d{6}$/, permission: z.enum(['pos.discount.override']), maxDiscountBp: z.int().min(1).max(10000) }` → 200 `{ overrideToken: z.jwt(), expiresIn, approver: { id, displayName } }` · 401/403/423/429 |
| Galat | `OVERRIDE_LIMIT_EXCEEDED: 403 { limitBp }` · `OVERRIDE_TOKEN_USED: 401` · `OVERRIDE_TOKEN_INVALID: 401` |
| Facade `CoreIam` | `manualDiscountLimitBp`, `verifyOverride`, `consumeOverride(tx, token, ctx, ref: 'order:<id>')` |
| Data | `iam.pin_override_grant` (baru, outlet, RLS + FORCE, `app` SELECT/INSERT + UPDATE kolom `consumed_at`, `consumed_ref`) · baca/tulis `iam.role`, `role_permission`, `role_default_grant`, `user`, `pin_device_throttle` · `platform.audit_log` |

## Pembagian tugas (M4: tiap PR ≤±400 non-test)
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1/2 (±200) | Izin + registry + test registry, `manualDiscountLimitBp` (`/auth/pin`, facade), `canOverrideDiscount`, CLI `role:*` + audit, test AC1–2, AC6 (CLI) | `packages/contracts/src/iam/`, `apps/api/src/modules/core-iam/`, `core-pos/domain/default-permissions.ts`, `platform/audit/actions.ts`, `cli.ts` |
| BE · PR 2/2 (±240, base PR 1) | Migrasi grant + RLS/GRANT kolom, `POST /auth/pin-override`, `typ` di `tokens.ts`, `verifyOverride`/`consumeOverride`, setelan TTL, test AC3–6 | `apps/api/drizzle/`, `packages/contracts/src/{iam,common}/`, `apps/api/src/modules/core-iam/`, `platform/auth/` |
| FE · DevOps · QA | FE: — (dialog di CORE_POS-008) · DevOps: runbook `role:*` + `roles:sync` tenant lama · QA: brute-force/replay/token confusion | `infra/home-server/README.md`, `tests/security/` |

**Riset:** Moka *PIN Access* per hak "Apply Discounts" ([Moka PIN](https://help.mokapos.com/cara-mengatur-pin-untuk-akses-karyawan)); Majoo otorisasi PIN atasan untuk komplimen/diskon khusus ([Majoo](https://majoo.id/panduan-pengguna/detail/306)). Sekali pakai + TTL pendek mengikuti pola grant tiket login (CORE_IAM-005).
**Di luar scope:** editor peran backoffice (B12), override void/refund (F1-POS-6/7 menambah nilai `permission`), override offline (dilarang, F1-OFF).
