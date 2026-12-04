# CORE_IAM-002 — Blokir PIN gagal beruntun, buka kunci oleh Manager, throttle per perangkat
**Modul:** CORE_IAM · **BP:** BP-03.S1, BP-01.S5; BR-01-6, BR-01-9, BR-03-12 · **Backlog:** F1-IAM-1 · **Estimasi:** ≤1 hari agen
· **Status:** Ready (supervisor)
**Dependensi:** CORE_IAM-001 (login PIN + kunci sementara), PLATFORM-004 (`syncSystemRoles`) · **Dibutuhkan oleh:** pilot (syarat review CORE_IAM-001)
**Konteks (≤5):** `CLAUDE.md`, `BP-01` (BR-01-9), `ERD.md` §3–5, `CORE_IAM-001.md`, `E1-seed.md`.

**User story:** Sebagai Owner/Manager, saya ingin PIN staf yang ditebak berulang diblokir dan hanya bisa dibuka oleh saya dengan alasan
tercatat, dan tablet kasir menunda login bila banyak PIN salah, agar tablet yang tertinggal di meja kasir tidak bisa dipakai menebak PIN.

## Aturan
- **Dasar:** PIN kasir diverifikasi server, jadi tergolong *memorized secret* (NIST SP 800-63B §5.2.2 / rev4 §3.2.2): gagal beruntun
  wajib dibatasi **≤100** ([NIST](https://pages.nist.gov/800-63-3/sp800-63b.html)). Default 10 dipakai sebagai pilihan lebih ketat
  (PIN 6 digit, perangkat kasir dipakai bersama). POS sejenis (Shopify POS, Square, Atlas)
  menyerahkan reset PIN staf ke pemilik/manajer ([Shopify](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/manage-your-shopify-pos-pin),
  [Atlas](https://help.atlas.kitchen/merchant-portal/reset-pin)).
- **Tiga lapis** (setelan platform, ERD §5): kunci sementara CORE_IAM-001 (`auth.pin_max_attempts` 5 → `auth.pin_lock_minutes` 15) ·
  **blokir** saat `pin_consecutive_failures` mencapai `auth.pin_max_consecutive_failures` (default 10, rentang 3–10; nilai efektif =
  max(setelan, `auth.pin_max_attempts`), di luar rentang → default) · **throttle perangkat** saat gagal PIN semua staf di satu perangkat
  mencapai `auth.pin_device_max_failures` (default 20, rentang 10–100) dalam jendela `auth.pin_lock_minutes`.
- `pin_consecutive_failures` **tidak** direset oleh kunci sementara; direset hanya oleh login sukses staf itu, buka kunci, atau reset PIN
  (login sukses staf lain tidak mereset, jadi kasir tidak bisa "mencuci" hitungan PIN Manager).
- **Urutan `POST /auth/pin`:** (1) perangkat `blocked_until > now` → 429 `RATE_LIMITED`, tanpa menghitung apa pun; (2–3) user & penugasan
  (CORE_IAM-001); (4) `pin_blocked_at` terisi → 423 `PIN_BLOCKED` tanpa verifikasi argon2id; (5) kunci sementara → 423 `PIN_LOCKED`;
  (6) argon2id; (7) satu `UPDATE … RETURNING` atomik menaikkan kedua hitungan, mengunci, dan/atau memblokir (blokir menang atas kunci).
  Setiap hasil `INVALID_CREDENTIALS` (termasuk user tidak ada, nonaktif, atau tenant lain) menaikkan throttle perangkat lewat satu upsert
  atomik; percobaan yang mencapai batas tetap mendapat hasilnya sendiri, throttle berlaku mulai percobaan berikutnya.
- `attemptsLeft` = min(sisa ke kunci sementara, sisa ke blokir).
- **Buka kunci** oleh pemegang `iam.pin.unlock` (bawaan Owner & Manager, `sinceVersion` 2 lewat `syncSystemRoles`) yang login PIN di
  perangkat outlet target: target wajib ditugaskan di outlet token (atau semua outlet), bukan diri sendiri, alasan wajib. Mengosongkan
  `pin_failed_count`, `pin_locked_until`, `pin_consecutive_failures`, `pin_blocked_at`. Target tidak terkunci → 200 tanpa perubahan & tanpa audit.
- **Audit** (`platform.audit_log`, transaksi yang sama): `auth.pin_blocked` (aktor = target, perangkat), `auth.pin_unlocked` (aktor = pembuka,
  `entity` = target, `before` status PIN, `reason`), `auth.pin_device_throttled` (aktor = perangkat). Tanpa outbox (tidak ada pendengar).
- **Pemulihan bila Owner satu-satunya terblokir** (tidak ada pemegang `iam.pin.unlock` lain): Owner login kata sandi di backoffice lalu
  reset PIN dirinya (G1-6; reset mengosongkan empat kolom PIN). Bila kata sandi juga hilang: operator CLI G1-9 reset kata sandi
  (resolve `--tenant-code` + audit) → Owner login backoffice → reset PIN (G1-6). G1-9 tidak mereset PIN.
- **Offline (untuk story PIN offline, BR-03-12):** batas yang sama dihitung lokal; staf `blocked` tidak ikut snapshot PIN offline.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** default (5/15 mnt, blokir 10) **When** Sari salah PIN 5× → 423 `PIN_LOCKED`; pada t+15m salah lagi 4× **Then** 401 `attemptsLeft` 4, 3, 2, 1; percobaan ke-10 → 423 `PIN_BLOCKED`, `pin_blocked_at` terisi, satu audit `auth.pin_blocked`; PIN benar sehari kemudian → 423 `PIN_BLOCKED`. Sari login sukses setelah 7 gagal → hitungan beruntun 0. 10 percobaan salah paralel saat hitungan 8 → blokir tepat sekali, satu audit | `pin-block.consecutive` (jam palsu) |
| AC2 | **Given** Sari diblokir, Rina (Owner, semua outlet) login di A·SNP·K1 **When** `POST /iam/users/{Sari}/pin-unlock {reason}` **Then** 200 `pinStatus: normal`, empat kolom PIN kosong/0, audit `auth.pin_unlocked` (aktor Rina, alasan, `before: blocked`); Sari login PIN benar → 200. Sari (kasir) membuka Bima → 403 `FORBIDDEN`; Rina membuka dirinya → 403 `FORBIDDEN`; Rina di perangkat SNP membuka Joko (KMG) → 403 `USER_NOT_IN_OUTLET`; tanpa `reason` → 400; target tidak terkunci → 200 tanpa audit | `pin-unlock.manager` |
| AC3 | **Given** `auth.pin_device_max_failures=10` **When** di K1 dalam 15 mnt terjadi 10 gagal (Sari 4, Bima 4, `userId` acak 2) **Then** percobaan ke-11 siapa pun (termasuk PIN benar Rina) → 429 `RATE_LIMITED {retryAt}` + header `Retry-After`, hitungan user tidak berubah, satu audit `auth.pin_device_throttled`; K2 di outlet yang sama tetap normal; pada `retryAt` K1 normal lagi | `pin-throttle.device` (jam palsu) |
| AC4 | **Isolasi tenant.** **Given** Dewi (B) diblokir **When** Rina (A) membuka `userId` Dewi **Then** 404 `NOT_FOUND`, Dewi tetap diblokir. Login `userId` Dewi di perangkat A → 401, hitungan Dewi tetap, throttle yang naik hanya milik perangkat A. `withTenant(A)` tidak melihat baris `pin_device_throttle` B (tenant-isolation PLATFORM-001 mencakup tabel baru) | `pin-block.tenant-isolation`, `tenant-isolation.int.test.ts` |
| AC5 | **Given** setelan blokir 3 sementara `auth.pin_max_attempts` 5 **Then** blokir efektif 5; nilai 50 → default 10. **Given** tenant dengan `defaults_version` 1 **When** `syncSystemRoles` 2× **Then** `iam.pin.unlock` hanya ditambahkan ke Owner & Manager sekali, `defaults_version = 2` | `pin-settings`, `default-roles.sync` |
| AC6 | **Given** `/pos/login` di Chrome Android (tablet) dan Safari iPad **When** staf terkunci/diblokir/perangkat ditunda **Then** daftar staf menampilkan ikon gembok; ketuk staf terkunci → "Terkunci sampai HH:MM" (zona outlet); diblokir → "PIN diblokir, minta Manager/Owner membuka"; 429 → "Terlalu banyak PIN salah di tablet ini, coba lagi pukul HH:MM"; Manager yang login membuka lewat menu staf + isian alasan; smoke lulus di profil `Galaxy Tab S4 landscape` dan `iPad (gen 7) landscape` | `e2e/pos-pin-unlock.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/`, `common/http.ts`)
| Unit | Bentuk |
|---|---|
| `ERROR_STATUS` (tambah) | `PIN_BLOCKED: 423` (tanpa details) · `RATE_LIMITED: 429` details `{ retryAt: Timestamp }` |
| `POST /auth/pin` (tambah galat) | 423 `PIN_BLOCKED` · 429 `RATE_LIMITED {retryAt}` + header `Retry-After` (detik) |
| `GET /pos/staff` (tambah field, tidak breaking) | `staff: [{ id, displayName, pinStatus: 'normal'\|'locked'\|'blocked', lockedUntil?: Timestamp }]` |
| `POST /iam/users/{userId}/pin-unlock` · Bearer PIN · izin `iam.pin.unlock` | body strict `{ reason: string 3–200 }` → 200 `{ userId, pinStatus: 'normal' }` · 400 `VALIDATION` · 403 `FORBIDDEN` / `USER_NOT_IN_OUTLET` · 404 `NOT_FOUND` |
| `PERMISSION` | `iamPinUnlock: 'iam.pin.unlock'` |

## Dampak data (atribut: `ERD.md` §4, setelan: §5)
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.user | tambah `pin_consecutive_failures` int (0), `pin_blocked_at` Waktu?; tulis atomik | tenant |
| iam.pin_device_throttle (**baru**) | upsert per percobaan gagal; unik (tenant, `device_id`); RLS + `FORCE`; `app` SELECT/INSERT/UPDATE | outlet |
| iam.role_permission, role | sync `iam.pin.unlock` (v2) | tenant |
| platform.platform_setting | baca `auth.pin_max_consecutive_failures`, `auth.pin_device_max_failures` (default di migrasi + seed E1) | platform |
| platform.audit_log | tulis 3 aksi di atas | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±300 baris non-test) | Migrasi (2 kolom, tabel + RLS, default setelan), `PlatformSettings` 2 kunci, PinLogin (urutan + upsert throttle), use case & controller unlock, `defaultRoles` v2, kontrak, test AC1–5 | `packages/contracts/src/{iam,common}/`, `apps/api/src/modules/core-iam/`, `apps/api/src/platform/settings/`, `apps/api/drizzle/`, `apps/api/src/seed/` |
| FE · PR 2 (±200 baris non-test) | Status PIN di daftar staf, pesan 423/429, menu buka kunci + alasan, MSW, smoke AC6 | `apps/staff/src/features/auth/`, `apps/staff/src/routes/pos/`, `apps/staff/src/mocks/` |
| QA | Tebak PIN bergiliran antar nama, balapan paralel, `userId` tenant lain, bypass urutan (PIN benar saat diblokir/ditunda) | `tests/security/` |

**Di luar scope:** reset/ganti PIN (G1-6), hapus throttle manual dari backoffice, login PIN offline, notifikasi ke Owner saat blokir.
