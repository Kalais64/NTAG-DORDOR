# CORE_IAM-002 — Blokir PIN gagal beruntun, buka kunci oleh Manager, throttle per perangkat
**Modul:** CORE_IAM · **BP:** BP-03.S1, BP-01.S5; BR-01-6, BR-01-9, BR-03-12 · **Backlog:** F1-IAM-1 · **Estimasi:** ≤1 hari agen
· **Status:** Ready (supervisor) · diamandemen 8 Des (registry izin, BACKLOG §D2 butir 2; uji ulang supervisor di PR #26)
· Amandemen 11 Des 2026: QA-I002-01/02/03 (PR #73)
· Amandemen 11 Des 2026 (PR #63): hierarki buka kunci `canActOn` bersama CORE_IAM-007, 403 `ROLE_HIERARCHY` + audit `rejected`,
  `entity_id` audit throttle = `id` baris throttle (menutup "Menunggu PR #63" di `docs/qa/SEC-IAM002-PIN.md`)
· Amandemen 11 Des 2026 (sinkron kode #58/#59/#63): siklus status PIN & hierarki dirujuk ke ERD; 403/423 tidak menaikkan throttle; `lockedUntil` hanya `locked`
**Dependensi:** CORE_IAM-001 (login PIN + kunci sementara), PLATFORM-004 (`syncSystemRoles`) · **Dibutuhkan oleh:** pilot (syarat review
CORE_IAM-001); semua story penambah izin (CORE_IAM-007/009, CORE_POS-005/006, CORE_SHIFT-002, CORE_CATALOG-002, G1-10) memakai registry dari sini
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
  Staf aktif tanpa PIN (`pin_hash IS NULL`) diperlakukan sama dengan staf tak dikenal: 401 `INVALID_CREDENTIALS` byte-identik, hitungan
  user tidak berubah, throttle perangkat tetap naik; berlaku juga untuk staf tanpa PIN di outlet lain (401, bukan 403). Staf ber-PIN di
  outlet lain tetap 403 `USER_NOT_IN_OUTLET` (CORE_IAM-001 AC4 tidak terdampak). Daftar staf sudah menyaring staf tanpa PIN, sehingga
  enumerasi tertutup (QA-I002-02, diterima supervisor).
  Setiap hasil `INVALID_CREDENTIALS` (termasuk user tidak ada, nonaktif, tanpa PIN, atau tenant lain) menaikkan throttle perangkat lewat
  upsert di bawah kunci baris; 403 `USER_NOT_IN_OUTLET` dan 423 tidak menaikkan; audit hanya oleh percobaan yang memasang `blocked_until`. "Mencapai batas" = `failed_count >=
  auth.pin_device_max_failures`, jadi batas yang diturunkan di tengah jendela tetap menunda (QA-I002-03). Percobaan yang mencapai batas
  tetap mendapat hasilnya sendiri, throttle berlaku mulai percobaan berikutnya.
- **Normalisasi ID (QA-I002-01):** `userId` di body `/auth/pin` dan `:userId` pin-unlock dinormalisasi huruf kecil di kontrak; pembanding
  "diri sendiri" pada buka kunci tidak peka huruf.
- `attemptsLeft` = min(sisa ke kunci sementara, sisa ke blokir).
- **Registry izin bawaan per modul pemilik** (menggantikan `sinceVersion` + `role.defaults_version`): setiap modul inti maupun opsional
  mendaftarkan `{role: SystemRoleCode, permission}[]` miliknya lewat provider DI `MODULE_DEFAULT_PERMISSIONS` (arah modul → core-iam, sesuai
  DAG); `default-roles.ts` hanya memuat 5 peran + izin `iam.*`. Prefiks izin = modul pendaftar (`pos.*` hanya core-pos, dst.); pasangan
  (peran, izin) ganda atau prefiks asing → aplikasi gagal start. `syncSystemRoles(tx)` (pemanggil tidak berubah: provisioning, seed, sync
  tenant yang ada) per peran `is_system`: `INSERT iam.role_default_grant … ON CONFLICT DO NOTHING RETURNING`, lalu **hanya** untuk baris yang
  baru tercatat `INSERT role_permission … ON CONFLICT DO NOTHING`. Buku append-only (`app` SELECT/INSERT), jadi izin bawaan yang sengaja dicabut
  operator tidak kembali. Migrasi: isi buku dari izin bawaan dengan `sinceVersion ≤ role.defaults_version` (sudah pernah diterapkan, termasuk
  yang sudah dicabut), lalu hapus kolom `defaults_version` dan field `sinceVersion`.
- **Buka kunci** oleh pemegang `iam.pin.unlock` (bawaan Owner & Manager, didaftarkan core-iam di registry) yang login PIN di
  perangkat outlet target: target wajib ditugaskan di outlet token (atau semua outlet), bukan diri sendiri, alasan wajib. Mengosongkan
  `pin_failed_count`, `pin_locked_until`, `pin_consecutive_failures`, `pin_blocked_at`. Target tidak terkunci → 200 tanpa perubahan & tanpa audit.
  Urutan cek: diri sendiri 403 `FORBIDDEN` → target tidak terlihat (tenant lain/RLS, `userId` tak sah) 404 `NOT_FOUND` **sebelum** hierarki
  (peran user tenant lain tidak bocor) → tidak di outlet 403 `USER_NOT_IN_OUTLET` → hierarki 403 `ROLE_HIERARCHY` → status PIN. Hierarki
  dicek sebelum status PIN, jadi target tidak terkunci pun tetap 403 (penolakan tidak membocorkan status kunci). Baris target `FOR UPDATE`.
- **Hierarki buka kunci (anti-eskalasi, satu aturan dengan CORE_IAM-007):** fungsi domain `canActOn` (`core-iam/domain/role-hierarchy.ts`)
  dipakai bersama CORE_IAM-002 dan CORE_IAM-007. Pelaku = peran efektif pembuka di outlet token; target = **semua** peran penugasan target
  di tenant (semua outlet); setiap peran target harus lolos: (1) pelaku Owner → selalu boleh, termasuk atas Owner lain; (2) target memegang
  Owner → hanya Owner (`ownerOnly`); (3) pelaku dan target peran sistem → pangkat target < pangkat pelaku (Owner 3, Manager 2, Kasir/
  Barista/Pelayan 1; setara ditolak, jadi Manager→Manager dan Kasir ber-`iam.pin.unlock`→Kasir ditolak); (4) pelaku atau target peran
  kustom → izin target ⊆ izin pelaku. Pelaku kehilangan peran di outlet di tengah permintaan → ditolak. Pangkat = aturan sistem, bukan setelan
  (ERD §5 Konstanta; aturan data di ERD §3 `role`).
- **Audit** (`platform.audit_log`, transaksi yang sama): `auth.pin_blocked` (aktor = target, perangkat), `auth.pin_unlocked` (aktor = pembuka,
  `entity` = target, `before` = `{pinStatus, lockedUntil, blockedAt, failedCount, consecutiveFailures}`, `reason`), `auth.pin_device_throttled`
  (aktor = perangkat, `entity_type` `iam.pin_device_throttle`, `entity_id` = `id` baris throttle perangkat itu, tetap per perangkat;
  `after.failedCount` = hitungan sebenarnya). Penolakan hierarki: `auth.pin_unlocked` `result: rejected` ter-commit tanpa mengubah PIN,
  `before` sama, `after` = `{pinStatus, rejectCode: 'ROLE_HIERARCHY', ownerOnly, outranked (kode peran sistem target yang tidak di bawah
  pembuka), targetRoles, missingPermissions}` (larik terurut). Tanpa outbox (tidak ada pendengar).
- **Pemulihan bila Owner satu-satunya terblokir** (tidak ada pemegang `iam.pin.unlock` lain): Owner login kata sandi di backoffice lalu
  reset PIN dirinya (G1-6; reset mengosongkan empat kolom PIN). Bila kata sandi juga hilang: operator CLI G1-9 reset kata sandi
  (resolve `--tenant-code` + audit) → Owner login backoffice → reset PIN (G1-6). G1-9 tidak mereset PIN.
- **Offline (untuk story PIN offline, BR-03-12):** batas yang sama dihitung lokal; staf `blocked` tidak ikut snapshot PIN offline.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** default (5/15 mnt, blokir 10) **When** Sari salah PIN 5× → 423 `PIN_LOCKED`; pada t+15m salah lagi 4× **Then** 401 `attemptsLeft` 4, 3, 2, 1; percobaan ke-10 → 423 `PIN_BLOCKED`, `pin_blocked_at` terisi, satu audit `auth.pin_blocked`; PIN benar sehari kemudian → 423 `PIN_BLOCKED`. Sari login sukses setelah 7 gagal → hitungan beruntun 0. 10 percobaan salah paralel saat hitungan 8 → blokir tepat sekali, satu audit | `pin-block.consecutive` (jam palsu) |
| AC2 | **Given** Sari diblokir, Rina (Owner, semua outlet) login di A·SNP·K1 **When** `POST /iam/users/{Sari}/pin-unlock {reason}` **Then** 200 `pinStatus: normal`, empat kolom PIN kosong/0, audit `auth.pin_unlocked` (aktor Rina, alasan, `before: blocked`); Sari login PIN benar → 200. Sari (kasir) membuka Bima → 403 `FORBIDDEN`; Rina membuka dirinya → 403 `FORBIDDEN`; Rina di perangkat SNP membuka Joko (KMG) → 403 `USER_NOT_IN_OUTLET`; tanpa `reason` → 400; target tidak terkunci → 200 tanpa audit | `pin-unlock.manager` |
| AC7 | **Hierarki.** **Given** Rina (Owner) dan Owner kedua diblokir, Maya (Manager SNP) login di A·SNP·K1 **When** Maya membuka Rina **Then** 403 `ROLE_HIERARCHY`, Rina tetap diblokir, audit `auth.pin_unlocked` `rejected` (aktor Maya, alasan, `ownerOnly: true`); Rina tidak terkunci → tetap 403. Maya membuka Manager lain → 403, audit `outranked: ['manager']`; staf Kasir di SNP + Manager di KMG → 403 `outranked: ['manager']`; Maya membuka Sari (Kasir) atau peran kustom yang izinnya ⊆ izin Maya → 200. Kasir yang diberi `iam.pin.unlock` membuka Kasir/Barista → 403 `ROLE_HIERARCHY`. Peran kustom target berizin di luar izin pembuka → 403, `missingPermissions` terisi. Rina membuka Manager dan Owner kedua → 200. Maya (A) membuka Owner/Kasir tenant B → 404 `NOT_FOUND` tanpa audit, B tetap diblokir | `role-hierarchy` (unit `canActOn`), `pin-unlock.hierarchy` |
| AC3 | **Given** `auth.pin_device_max_failures=10` **When** di K1 dalam 15 mnt terjadi 10 gagal (Sari 4, Bima 4, `userId` acak 2) **Then** percobaan ke-11 siapa pun (termasuk PIN benar Rina) → 429 `RATE_LIMITED {retryAt}` + header `Retry-After`, hitungan user tidak berubah, satu audit `auth.pin_device_throttled`; K2 di outlet yang sama tetap normal; pada `retryAt` K1 normal lagi | `pin-throttle.device` (jam palsu) |
| AC4 | **Isolasi tenant.** **Given** Dewi (B) diblokir **When** Rina (A) membuka `userId` Dewi **Then** 404 `NOT_FOUND`, Dewi tetap diblokir. Login `userId` Dewi di perangkat A → 401, hitungan Dewi tetap, throttle yang naik hanya milik perangkat A. `withTenant(A)` tidak melihat baris `pin_device_throttle` B (tenant-isolation PLATFORM-001 mencakup tabel baru) | `pin-block.tenant-isolation`, `tenant-isolation.int.test.ts` |
| AC5 | **Given** setelan blokir 3 sementara `auth.pin_max_attempts` 5 **Then** blokir efektif 5; nilai 50 → default 10. **Given** tenant A hasil migrasi (buku terisi dari izin lama; `pos.payment.cash` Kasir sudah dicabut operator sebelumnya) **When** `syncSystemRoles` 2× **Then** `iam.pin.unlock` ditambahkan ke Owner & Manager sekali (2 baris buku, 2 `role_permission`), `pos.payment.cash` Kasir tetap tercabut; operator mencabut `iam.pin.unlock` dari Manager lalu sync → tidak kembali. Modul uji mendaftarkan `pos.x` dari core-shift atau pasangan ganda → start gagal. `withTenant(B)` tidak melihat buku A; `app` UPDATE/DELETE buku → ditolak | `pin-settings`, `default-roles.sync`, `default-roles.registry` |
| AC6 | **Given** `/pos/login` di Chrome Android (tablet) dan Safari iPad **When** staf terkunci/diblokir/perangkat ditunda **Then** daftar staf menampilkan ikon gembok; ketuk staf terkunci → "Terkunci sampai HH:MM" (zona outlet); diblokir → "PIN diblokir, minta Manager/Owner membuka"; 429 → "Terlalu banyak PIN salah di tablet ini, coba lagi pukul HH:MM"; Manager yang login membuka lewat menu staf + isian alasan; smoke lulus di profil `Galaxy Tab S4 landscape` dan `iPad (gen 7) landscape` | `e2e/pos-pin-unlock.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/iam/`, `common/http.ts`)
| Unit | Bentuk |
|---|---|
| `ERROR_STATUS` (tambah) | `PIN_BLOCKED: 423` (tanpa details) · `RATE_LIMITED: 429` details `{ retryAt: Timestamp }` · `ROLE_HIERARCHY: 403` (tanpa details; UI "Peran staf ini setara atau di atas peran Anda"; dipakai juga CORE_IAM-007) |
| `POST /auth/pin` (tambah galat) | body `userId` = `EntityIdSchema` (UUID, dinormalisasi huruf kecil) · 401 `INVALID_CREDENTIALS` juga untuk staf tanpa PIN · 423 `PIN_BLOCKED` · 429 `RATE_LIMITED {retryAt}` + header `Retry-After` (detik) |
| `GET /pos/staff` (tambah field, tidak breaking) | `staff: [{ id, displayName, pinStatus: 'normal'\|'locked'\|'blocked', lockedUntil?: Timestamp }]`; `pinStatus` wajib (`blocked` mengalahkan `locked`, ERD §3 `user`); `lockedUntil` hanya bila `locked` |
| `POST /iam/users/{userId}/pin-unlock` · Bearer PIN · izin `iam.pin.unlock` | params strict `PinUnlockParamsSchema { userId: EntityIdSchema }` (huruf kecil; diri sendiri dibandingkan tak peka huruf) · body strict `{ reason: string 3–200 }` → 200 `{ userId, pinStatus: 'normal' }` · 400 `VALIDATION` · 403 `FORBIDDEN` (diri sendiri/tanpa izin) / `USER_NOT_IN_OUTLET` / `ROLE_HIERARCHY` · 404 `NOT_FOUND` (sebelum hierarki) |
| `PERMISSION` | `iamPinUnlock: 'iam.pin.unlock'` |

## Dampak data (siklus status PIN & hierarki: `ERD.md` §3 `user`/`role`, atribut: §4, setelan & konstanta: §5)
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.user | tambah `pin_consecutive_failures` int (0), `pin_blocked_at` Waktu?; tulis atomik | tenant |
| iam.pin_device_throttle (**baru**) | upsert per percobaan gagal; unik (tenant, `device_id`); RLS + `FORCE`; `app` SELECT/INSERT/UPDATE | outlet |
| iam.role_default_grant (**baru**: buku izin bawaan; unik (tenant, role, permission); RLS + `FORCE`; `app` SELECT/INSERT) | tulis lewat `syncSystemRoles` + migrasi isi awal | tenant |
| iam.role (hapus `defaults_version`), role_permission | sync `iam.pin.unlock` | tenant |
| platform.platform_setting | baca `auth.pin_max_consecutive_failures`, `auth.pin_device_max_failures` (default di migrasi + seed E1) | platform |
| iam.user_outlet_role, iam.role, iam.role_permission | baca peran efektif pembuka + semua peran target (hierarki) | tenant |
| platform.audit_log | tulis 3 aksi di atas (`auth.pin_unlocked` ok/rejected) | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±380 baris non-test; bila >±400, registry jadi PR BE tersendiri yang merge lebih dulu) | Registry `MODULE_DEFAULT_PERMISSIONS` untuk semua modul + buku `role_default_grant` + migrasi isi awal/hapus `defaults_version` + `syncSystemRoles` baru (±90), migrasi PIN (2 kolom, tabel + RLS, default setelan), `PlatformSettings` 2 kunci, PinLogin (urutan + upsert throttle), use case & controller unlock + `domain/role-hierarchy.ts` (`canActOn`, dipakai ulang CORE_IAM-007), kontrak, test AC1–5, AC7 | `packages/contracts/src/{iam,common}/`, `apps/api/src/modules/core-iam/`, `apps/api/src/platform/settings/`, `apps/api/drizzle/`, `apps/api/src/seed/` |
| FE · PR 2 (±200 baris non-test) | Status PIN di daftar staf, pesan 423/429, menu buka kunci + alasan, MSW, smoke AC6 | `apps/staff/src/features/auth/`, `apps/staff/src/routes/pos/`, `apps/staff/src/mocks/` |
| QA | Tebak PIN bergiliran antar nama, balapan paralel, `userId` tenant lain, bypass urutan (PIN benar saat diblokir/ditunda) | `tests/security/` |

**Di luar scope:** reset/ganti PIN (G1-6), hapus throttle manual dari backoffice, login PIN offline, notifikasi ke Owner saat blokir.
