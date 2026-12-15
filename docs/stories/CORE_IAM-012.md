# CORE_IAM-012 — PIN override atasan sekali pakai (`pin_override_grant`)
**Modul:** CORE_IAM · **BP:** BP-04.S4; BR-04-5 · **Backlog:** prasyarat F1-POS-2 (P1), dipakai ulang F1-POS-6/7 · **Estimasi:** 1 hari agen (1 PR BE) · **Status:** Ready
**Dependensi:** CORE_IAM-011 (izin `pos.discount.override`, `CoreIam.manualDiscountLimitBp`), CORE_IAM-001/002 (verifikasi PIN, lockout, blokir, throttle perangkat), PLATFORM-005 (`tokens.ts`), PLATFORM-011 (audit) · **Dibutuhkan oleh:** CORE_POS-008, F1-POS-6/7 (void/refund: izin lain, tanpa `maxDiscountBp`) · BE boleh paralel dengan BE CORE_POS-007
**Konteks (≤5):** `CLAUDE.md`, `BP-04` (BR-04-5), `ERD.md` §3–5, `CORE_IAM-002.md`, `CORE_IAM-011.md`.

**User story:** Sebagai kasir saya meminta atasan memasukkan PIN untuk tindakan di atas wewenang saya; persetujuan itu hanya berlaku
sekali, singkat, di perangkat ini, untuk saya, dan untuk batas yang disetujui.

## Aturan
- **`POST /auth/pin-override` (Bearer PIN):** body discriminated union `permission`; Fase 1 hanya `{ approverUserId, pin,
  permission: 'pos.discount.override', maxDiscountBp: int 1..10000 }` (F1-POS-6/7 menambah anggota tanpa `maxDiscountBp`).
  Approver = pelaku → 403 `FORBIDDEN` sebelum cek PIN. PIN diverifikasi lewat jalur, lockout, blokir beruntun, dan throttle perangkat
  yang **sama** dengan CORE_IAM-001/002 (transaksi core-iam sendiri). Lalu approver `active`, ditugaskan di outlet token, memegang
  izin (peran `kasir` → 403 `FORBIDDEN`), dan `maxDiscountBp ≤ manualDiscountLimitBp(approver)` (selain itu 403
  `OVERRIDE_LIMIT_EXCEEDED { limitBp }`); setiap tolak diaudit `auth.pin_override_rejected` (`after.rejectCode`). Sukses → insert `iam.pin_override_grant` (`max_bp` =
  `maxDiscountBp`, NULL untuk izin tanpa batas) + audit `auth.pin_override_granted` + JWT `{ typ: 'pin_override', jti, sub:
  approver, actor, tid, oid, did, perm, maxBp? }`, `exp` = `expires_at` = sekarang + `auth.pin_override_ttl_seconds` (ERD §5).
- **Verifikasi:** `CoreIam.verifyOverride(tx, token, ctx)` cek tanda tangan, `typ`, `exp`, ikatan `(tid, oid, did, actor, perm)`
  dengan request, approver masih `active` + memegang izin → `{ approverUserId, effectiveMaxBp }`; `effectiveMaxBp = min(maxBp, batas
  approver terbaru dari DB)` untuk `pos.discount.override`, `null` untuk izin tanpa batas. Gagal → 401 `OVERRIDE_TOKEN_INVALID`
  (izin dicabut → 403 `FORBIDDEN`).
- **Konsumsi sekali pakai:** `CoreIam.consumeOverride(tx, token, ctx, ref)` di transaksi pemanggil = `UPDATE iam.pin_override_grant
  SET consumed_at = now(), consumed_ref = ref WHERE jti = … AND consumed_at IS NULL AND expires_at > now() RETURNING`. 0 baris →
  baca ulang baris `jti`: `consumed_at` terisi → 401 `OVERRIDE_TOKEN_USED`; tidak ada / `expires_at` lewat → 401
  `OVERRIDE_TOKEN_INVALID`. Transaksi paralel menunggu kunci baris, lalu membaca `consumed_at` milik pemenang → `USED`. Rollback
  pemanggil = grant belum terpakai (aman diretry). Pola sama `account_login_grant`.
- **Pemisahan jenis token:** pemverifikasi access token PIN menolak klaim `typ` apa pun; `verifyOverride` hanya menerima
  `typ = 'pin_override'` (pola `tokens.ts`).
- **Kerahasiaan token:** token override tidak masuk `audit_log` (hanya `jti`), log aplikasi, maupun respons idempotensi tersimpan
  (rekaman hanya menyimpan hash request). Token di MSW, test, dan fixture dibangun saat runtime (gitleaks), tidak ada literal JWT.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** Sari (`kasir`) **When** `pin-override` PIN Mila, `maxDiscountBp: 2500` **Then** 200 `{ overrideToken, expiresIn: 120 }`, 1 baris grant `max_bp 2500`, audit granted. `approverUserId = Sari` → 403 `FORBIDDEN`; Bima (`kasir`) → 403; batas Mila 2000 → 403 `OVERRIDE_LIMIT_EXCEEDED { limitBp: 2000 }`; tanpa `maxDiscountBp` → 400; salah PIN Mila 5× → 423 `PIN_LOCKED` ter-commit + throttle perangkat naik | `pin-override.authz-lockout` |
| AC2 | **Anti-replay.** **Given** token sah **When** `consumeOverride` 2× berurutan, atau 2 transaksi paralel **Then** tepat satu sukses, lainnya 401 `OVERRIDE_TOKEN_USED`; transaksi pertama rollback → token masih bisa dipakai; lewat TTL (belum dipakai) → 401 `OVERRIDE_TOKEN_INVALID`, bukan `USED`; izin Mila dicabut sebelum dipakai → 403; batas Mila turun ke 1000 → `effectiveMaxBp = 1000` | `pin-override.consume` |
| AC3 | **Kebingungan jenis token.** **When** override token dipakai sebagai `Authorization: Bearer` → 401 `UNAUTHENTICATED`; access token PIN dipakai sebagai override → 401 `OVERRIDE_TOKEN_INVALID`; token perangkat/kasir/izin lain (`did`/`actor`/`perm` beda) → 401 `OVERRIDE_TOKEN_INVALID` | `pin-override.token-confusion` |
| AC4 | **Isolasi tenant & RLS.** `pin-override` di perangkat A dengan `approverUserId` B → 401 `INVALID_CREDENTIALS` (hitungan PIN B tetap 0); `withTenant(B)` membaca grant A → 0 baris; `app` DELETE grant, atau UPDATE kolom selain `consumed_at`/`consumed_ref` → ditolak; CHECK `max_bp` (izin diskon ⇔ terisi) menolak insert yang melanggar | `pin-override.tenant-isolation` |
| AC5 | **Kerahasiaan.** **When** AC1 sukses dan AC2 dikonsumsi **Then** baris `audit_log` & log aplikasi tidak memuat string token (hanya `jti`); test membangun token saat runtime | `pin-override.no-token-leak` |

## Sketsa kontrak (`packages/contracts/src/{iam,common}/`) & data
| Bagian | Bentuk |
|---|---|
| `POST /auth/pin-override` | req strict `z.discriminatedUnion('permission', [{ approverUserId: EntityIdSchema, pin: StaffPinSchema (iam/staff.ts), permission: z.literal('pos.discount.override'), maxDiscountBp: z.int().min(1).max(10000) }])` → 200 `{ overrideToken: z.jwt(), expiresIn, approver: { id, displayName } }` · 400/401/403/423/429 |
| Galat | `OVERRIDE_LIMIT_EXCEEDED: 403 { limitBp }` · `OVERRIDE_TOKEN_USED: 401` · `OVERRIDE_TOKEN_INVALID: 401` |
| Facade `CoreIam` | `verifyOverride(tx, token, ctx) → { approverUserId, effectiveMaxBp: number \| null }` · `consumeOverride(tx, token, ctx, ref: 'order:<id>')` |
| Data | `iam.pin_override_grant` (baru, outlet, RLS + FORCE, `app` SELECT/INSERT + UPDATE kolom `consumed_at`, `consumed_ref`) · baca `iam.user`, `role`, `role_permission`, tulis `user` (hitungan PIN), `pin_device_throttle` · `platform.audit_log` |

## Pembagian tugas (M4: ≤±400 non-test)
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±240, base chore setelah CORE_IAM-011 merge) | Migrasi grant + CHECK + RLS/GRANT kolom, `POST /auth/pin-override`, `typ` di `tokens.ts`, `verifyOverride`/`consumeOverride`, setelan TTL, test AC1–5 | `apps/api/drizzle/`, `packages/contracts/src/{iam,common}/`, `apps/api/src/modules/core-iam/`, `apps/api/src/platform/auth/`, `apps/api/src/platform/audit/actions.ts` (`auth.pin_override_granted`/`_rejected`) |
| FE · DevOps · QA | FE: — (dialog di CORE_POS-008) · DevOps: — · QA: brute-force PIN atasan, replay, token confusion | `tests/security/` |

**Riset:** Majoo otorisasi PIN atasan untuk komplimen/diskon khusus ([Majoo](https://majoo.id/panduan-pengguna/detail/306)); Moka *PIN Access* ([Moka PIN](https://help.mokapos.com/cara-mengatur-pin-untuk-akses-karyawan)). Sekali pakai + TTL pendek mengikuti pola grant tiket login (CORE_IAM-005).
**Di luar scope:** anggota `permission` void/refund (F1-POS-6/7), override offline (F1-OFF).
