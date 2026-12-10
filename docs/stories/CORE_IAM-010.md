# CORE_IAM-010 — Izin per outlet untuk route backoffice (outlet target eksplisit per request)
**Modul:** CORE_IAM + lapisan platform (`platform/auth`) · **BP:** BP-01.S5; BR-01-3, BR-01-6 · **Backlog:** G1-5a
· **Estimasi:** ≤0,5 hari agen · **Status:** Draft
**Dependensi:** CORE_IAM-005 (sesi backoffice, 403 fail-closed), CORE_IAM-002 (registry izin) · ADR-002 Adendum 3 Amandemen 1 butir 4
**Dibutuhkan oleh (prasyarat endpoint backoffice berizin pertama):** CORE_POS-005 (G1-5), G1-5b/5c/5d (CORE_IAM-009, CORE_POS-006, CORE_SHIFT-002),
CORE_IAM-007 (G1-7), CORE_CATALOG-002, `autoPrint` G1-10
**Konteks (≤5):** `CLAUDE.md`, `BP-01`, `ERD.md` §4, `CORE_IAM-005.md`, `adr/0002-security-definer-functions.md` (Amandemen 1).

**User story:** Sebagai Owner dengan beberapa outlet, saya ingin Manager outlet Senopati hanya bisa mengubah setelan Senopati, bukan Kemang,
walau keduanya masuk lewat backoffice yang sama.

## Aturan
- **Outlet target dari path, bukan dari token, body, query, atau header.** Token backoffice tidak membawa outlet (CORE_IAM-005). Setiap route
  backoffice ber-`@RequiresPermission(...perms)` wajib juga ber-`@PermissionScope(scope)` dengan salah satu cakupan:
  `{scope: 'outlet', outletParam}` — outlet dari parameter path (mis. `/outlets/{outletId}/…`); `{scope: 'tenant'}` — data milik tenant
  (katalog, BR-02-1): lolos hanya bila user memegang izin lewat penugasan **semua outlet** (`user_outlet_role.outlet_id` kosong, ERD);
  `{scope: 'any_outlet'}` — route lintas outlet (mis. daftar/kelola staf CORE_IAM-007): guard meloloskan bila izin dipegang di ≥1 outlet, dan use
  case **wajib** mempersempit lewat facade `CoreIam.permittedOutlets(tx, userId, perm)` atau `CoreIam.hasPermission` per outlet sasaran
  (aturan pangkat CORE_IAM-007 tetap di use case); facade ini hanya dipanggil use case modul, tidak dari `platform/`. Izin di semua outlet
  tidak pernah diturunkan dari izin di satu outlet (Am. 1, alternatif iv ditolak).
- **Arah dependensi (ADR-001, dependency-cruiser `platform-not-to-modules`):** guard di `platform/auth` tidak mengimpor modul dan tidak membaca
  tabel `iam.*`; ia hanya memakai port yang didefinisikan di `platform/auth` dan diimplementasi `core-iam/infra` (pola `UserStatusPort`):
  `PermissionPort` diperluas — `hasAll(tx, userId, outletId, perms)` (ada), `hasAllTenantWide(tx, userId, perms)`, `hasAllAnyOutlet(tx,
  userId, perms)` — dan `OutletResolverPort.resolveOutlet(tx, outletId) → {id} | null`. App gagal start bila port belum terdaftar.
- **Urutan guard (satu `tx` dalam `withTenant`, `tid` dari token):** AuthGuard (`kind`, `UserStatusPort`) → `resolveOutlet`; outlet tidak ada
  atau milik tenant lain (tak terlihat RLS) → **404 `NOT_FOUND`** identik → `@RequiresModule` dievaluasi atas outlet itu (BR-01-3, 403
  `MODULE_INACTIVE`) → `PermissionPort` sesuai cakupan, dibaca ulang per request, tanpa cache (ARCHITECTURE pola izin) → gagal **403
  `FORBIDDEN`**. Outlet yang lolos diteruskan ke handler sebagai `ResolvedOutlet` bermerek; handler tidak membaca ulang `outletId` mentah.
- **Fail-closed tetap:** route backoffice + `@RequiresPermission` tanpa cakupan sah → 403 saat runtime, dan test CI pemindai metadata gagal
  (menggantikan penanganan sementara CORE_IAM-005). Route ber-token PIN tidak berubah (outlet dari `oid` token, CORE_IAM-001).
- **Izin baca halaman setelan outlet (putusan orchestrator 9 Des):** `iam.outlet.settings.view`, bawaan Owner & Manager, didaftarkan core-iam di
  registry izin (`CORE_IAM_DEFAULT_PERMISSIONS`, kontrak `PERMISSION`, matriks `permission-registry.test.ts`). Setiap `GET` bagian halaman
  `/backoffice/outlets/:outletId/settings` (CORE_POS-005/006, CORE_IAM-009, CORE_SHIFT-002) memakai `@RequiresPermission('iam.outlet.settings.view')`
  + `{scope:'outlet', outletParam:'outletId'}`; izin tulis tetap milik modul tiap bagian. Berprefiks `iam.` karena registry menolak izin yang
  prefiksnya bukan milik modul pendaftar (`MODULE_PERMISSION_PREFIX`, `core-iam/domain/default-roles.ts`).
- Penolakan izin dicatat di log aplikasi (`authz.denied`: userId, perm, outletId, route); bukan audit (tidak mengubah data).
- Tenant `suspended` (BR-01-13) ditangani per endpoint tulis, bukan di story ini.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** tenant A: Rina Owner semua outlet, Dodi Manager hanya SNP; route uji `PUT /outlets/{outletId}/x` `{scope:'outlet'}` izin `pos.settings.manage` (bawaan Owner & Manager di fixture) **When** Dodi ke SNP → 200; Dodi ke KMG → 403 `FORBIDDEN`; Rina ke KMG → 200; izin Manager dicabut operator lalu request berikutnya Dodi ke SNP → 403 (tanpa login ulang). Registry: `iam.outlet.settings.view` dipegang Owner & Manager, tidak dipegang Kasir/Barista/Pelayan | `bo-permission.outlet`, `permission-registry.test.ts` |
| AC2 | **Isolasi tenant.** **Given** token Rina (`tid=A`) **When** path berisi id outlet tenant B, atau uuid acak **Then** 404 `NOT_FOUND` dengan body identik; `outletId` di body/query/header diabaikan untuk cek izin (handler menerima `ResolvedOutlet` dari path) | `bo-permission.tenant-isolation` |
| AC3 | **Given** route uji `{scope:'tenant'}` izin `catalog.manage` **Then** Rina (semua outlet) → 200; Dodi (Manager SNP, memegang `catalog.manage` di SNP) → 403. Route `{scope:'any_outlet'}` izin `iam.staff.manage`: Dodi → 200 dan `permittedOutlets` = [SNP]; user tanpa izin di outlet mana pun → 403. **Penyempitan wajib:** Dodi menyasar staf/data KMG lewat route `any_outlet` (`POST /iam/staff` dengan penugasan KMG, `PATCH /iam/staff/{staf KMG}`) → 403 `FORBIDDEN`; route uji `any_outlet` yang sengaja tidak mempersempit di use case tertangkap test ini (gagal) | `bo-permission.scope`, `bo-permission.any-outlet-narrowing` |
| AC4 | **Given** route uji ber-`@RequiresModule('MOD_KDS')` + `{scope:'outlet'}` **When** modul aktif di SNP saja **Then** SNP → 200, KMG → 403 `MODULE_INACTIVE` (dicek sebelum izin) | `bo-permission.module` |
| AC5 | **Fail-closed.** Route backoffice + `@RequiresPermission` tanpa cakupan → 403 walau Owner; test pemindai metadata semua route terdaftar gagal bila ada route seperti itu atau `outletParam` yang tidak ada di path route; token PIN ke route backoffice → 401 | `bo-permission.fail-closed`, `route-metadata.test.ts` |
| AC6 | **Given** shell backoffice di Chrome Android (tablet + HP) dan Safari iPad, Dodi memilih KMG di pemilih outlet **Then** tombol ubah disembunyikan (dari `permissions` `/bo/me`), dan request langsung tetap 403 dengan pesan "Anda tidak punya izin untuk outlet ini". Smoke di `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` | `e2e/bo-permission.spec.ts` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| Decorator (`platform/auth`) | `@RequiresPermission(...perms)` (ada) + `@PermissionScope({ scope: 'outlet', outletParam: 'outletId' } \| { scope: 'tenant' } \| { scope: 'any_outlet' })` |
| Port (`platform/auth`, impl. `core-iam/infra`) | `PermissionPort.hasAll(tx, userId, outletId, perms)` (ada) · `hasAllTenantWide(tx, userId, perms)` (penugasan semua outlet) · `hasAllAnyOutlet(tx, userId, perms)` · `OutletResolverPort.resolveOutlet(tx, outletId) → {id} \| null` |
| Facade `CoreIam` (use case modul saja) | `hasPermission(tx, userId, outletId, perm)` (ada) · `permittedOutlets(tx, userId, perm) → OutletId[]` |
| Galat | 403 `FORBIDDEN` · 403 `MODULE_INACTIVE` · 404 `NOT_FOUND` (sudah ada di `ERROR_STATUS`). Tanpa endpoint baru, tanpa event outbox |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.outlet | baca lewat `OutletResolverPort` (impl. core-iam, RLS) | tenant |
| iam.user_outlet_role, role_permission | baca lewat `PermissionPort` (guard) dan facade `CoreIam` (use case) | outlet / tenant |
| platform.outlet_module | baca (`@RequiresModule`) | outlet |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±170 baris non-test) | `@PermissionScope` + guard + `ResolvedOutlet` (±60), perluasan `PermissionPort` + `OutletResolverPort` di `platform/auth` dan adapter di `core-iam/infra` (±45), facade `permittedOutlets` (±15), urutan dengan `@RequiresModule` (±15), test pemindai metadata (±25), izin `iam.outlet.settings.view` di registry core-iam + kontrak + matriks test registry (±5), route uji khusus test, test AC1–5; dependency-cruiser lulus tanpa diubah | `apps/api/src/platform/auth/`, `apps/api/src/modules/core-iam/`, `apps/api/test/`, `packages/contracts/src/iam/permission.ts`, `apps/api/src/permission-registry.test.ts` |
| FE · PR 2 (±60 baris non-test) | Helper `can(outletId, perm)` dari `/bo/me`, sembunyikan aksi tanpa izin, pesan 403, MSW, smoke AC6 | `apps/staff/src/features/backoffice-auth/`, `apps/staff/src/mocks/`, `apps/staff/e2e/` |
| QA | Manipulasi `outletId` path/body/header, outlet tenant lain, izin dicabut di tengah sesi, route tanpa cakupan | `tests/security/` |

**Di luar scope:** editor peran/izin di backoffice (U2), blokir tulis saat tenant `suspended` (BR-01-13, per endpoint), cache izin.

> Catatan implementasi (review supervisor PR #54): test pemindai metadata route juga menolak `@PermissionScope` tanpa `@RequiresPermission`; `hasAllAnyOutlet` mensyaratkan SEMUA izin dipegang di outlet yang sama (atau lewat penugasan semua outlet), bukan tersebar di beberapa outlet.
