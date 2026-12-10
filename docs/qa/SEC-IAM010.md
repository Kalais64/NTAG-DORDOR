# Uji keamanan CORE_IAM-010 (izin per outlet backoffice)

**Keputusan: LULUS** (0 Blocker / 0 Major / 0 kebocoran lintas tenant; 2 **Minor** pengerasan pemindai rute statis ke `backend-engineer`, tidak diperbaiki di PR ini).
Basis uji `a6189a1` (`chore/ai-team-planning`, mencakup PR #64 CORE_IAM-010, #68 CI security, #72 CORE_SHIFT-002, #74 CORE_IAM-009) · Postgres 16 cluster sendiri port **5476** (5432/5433 tidak disentuh), role `app` NOBYPASSRLS · API `dist/main.js` `:3076` + probe `appModule` nyata dengan kunci Ed25519 & `LOGIN_LOG_HMAC_KEY` runtime.

## Skenario & hasil (`tests/security/iam010-backoffice-permissions.security.test.mjs` — BP-01.S5, BR-01-3/6)
| Kasus | Hasil | Temuan | Tingkat |
|---|---|---|---|
| Manipulasi `outletId` path lintas tenant / UUID acak / nol / bukan UUID / SQLi / `{uuid}` / spasi ekor / traversal / kapital tenant lain (`GET/PATCH /profile`, `GET/PUT /shift-settings`) | **LULUS** (1/1) | Semua **404 `NOT_FOUND`** byte-identik (A→B & B→A), 0 baris `audit_log`, tanpa bocor keberadaan outlet | — |
| Outlet tenant sendiri tanpa izin (Manager SNP→KMG lowercase & UPPERCASE, baca vs tulis Owner-only, Kasir, Owner dipersempit jadi Kasir di KMG) | **LULUS** (1/1) | Semua **403 `FORBIDDEN`**; UUID kapital outlet sah dinormalisasi DB (200); override spesifik mengalahkan `NULL` | — |
| Lintas skema token (POS PIN Rina Owner, `Device`, refresh backoffice, `alg:none`, kunci palsu) & user `disabled` mid-session | **LULUS** (1/1) | Semua **401 `UNAUTHENTICATED`** sebelum `resolveOutlet` (user `disabled` tidak dapat memindai keberadaan outlet) | — |
| `outletId` di body / query / header (`x-outlet-id`, `outlet-id`, `x-tenant-id`) & klaim ekstra JWT `oid` | **LULUS** (2/2) | Seluruhnya diabaikan (hanya path); lure ke KMG/B tetap 403/404 sebelum pipe body; body ekstra → 400 `VALIDATION`; decoy saat edit SNP tak menyentuh KMG | — |
| Pencabutan izin instan (`role_permission`, `user_outlet_role`) tanpa login ulang + balapan `holdLock` pada `iam.role_permission` | **LULUS** (1/1) | Berlaku pada request berikutnya (token sama) tanpa cache: 403, `canEdit`→`false`, `/bo/me` terbarui; request tertahan lock langsung 403 pasca-commit | — |
| Isolasi silang cakupan `tenant` vs `outlet` (Owner di semua outlet per-outlet tanpa `NULL`, Owner `NULL` dipersempit Kasir, pencabutan izin `tenant`) | **LULUS** (1/1) | Izin outlet tidak bisa dipakai di `tenant` (403); override Kasir menolak `tenant` (403); pencabutan pada `tenant` berlaku instan (403) | — |
| Isolasi `any_outlet` (izin tersebar lintas outlet, tersebar `NULL`+override spesifik, penyempitan `CoreIam.permittedOutlets`) | **LULUS** (1/1) | Izin tersebar lintas outlet & `NULL`+spesifik ditolak 403; `permittedOutlets` hanya meloloskan SNP dan menolak KMG/B/acak (403) | — |
| Urutan `@RequiresModule('MOD_KDS')` pada route backoffice `{scope:'outlet'}` | **LULUS** (1/1) | Lintas tenant (walau modul aktif di B) → **404** identik; nonaktif → **403 `MODULE_INACTIVE`** sebelum izin; penonaktifan berlaku instan tanpa cache | — |
| Pemindai rute fail-closed (`route-metadata.js`) untuk seluruh `appModule` & 10 variasi pelanggaran baru (termasuk multi-path, class-level, `DynamicModule`) | **LULUS** (1/1) | Seluruh route produksi lolos (0 `@Public()` berizin); 10/10 pelanggaran tertangkap; lihat celah pengerasan pemindai statis `QA-I010-01/02` | **Minor** |
| Penolakan runtime 403 fail-closed (tanpa scope, scope-only, param hilang, modul+tenant, `backoffice_refresh` berizin, warisan kelas induk) | **LULUS** (1/1) | Semua mengembalikan **403 `FORBIDDEN`** walau dipanggil Owner murni (termasuk route warisan kelas & `backoffice_refresh`) | — |
| RLS langsung role `app` (NOBYPASSRLS) pada `iam.outlet`, `iam.user_outlet_role`, `iam.role_permission`, `platform.outlet_module` | **LULUS** (1/1) | Tanpa tenant / UUID nol → 0 baris; konteks A melihat 0 baris B di keempat tabel | — |
| Jejak log API (`authz.denied`) & audit kebocoran rahasia | **LULUS** (1/1) | Penolakan 403 mencatat `authz.denied` (user/perm/outlet/route); 404 lintas tenant tidak mencatat `authz.denied`; 0 kebocoran token di log & `audit_log` | — |

## Temuan / Bug (pemilik: `backend-engineer`, tidak diperbaiki di PR ini)
| ID | Tingkat | Kelas masalah & repro singkat | Hasil vs harapan | Pemilik |
|---|---|---|---|---|
| **QA-I010-01** | **Minor** | **Static Route Scanner Blind Spot (controller inheritance).** Buat `class BaseCtrl` dengan `@Get('leak') @AuthSchemes('backoffice') @RequiresPermission(P)` tanpa `@PermissionScope`, lalu `@Controller('sub') class SubCtrl extends BaseCtrl {}`; jalankan `collectRoutes([SubCtrl])`. | `collectRoutes` (`apps/api/src/platform/auth/route-metadata.ts:57`) hanya membaca `Object.getOwnPropertyNames(proto)` sehingga mengembalikan `[]` (0 pelanggaran), walau NestJS mendaftarkan route-nya. Runtime tetap **403 `FORBIDDEN`** (fail-closed) dan 0 controller produksi memakai pewarisan saat ini. Harapan: telusuri rantai prototipe seperti `MetadataScanner` NestJS. | backend-engineer |
| **QA-I010-02** | **Minor** | **Static Route Scanner Gap (`@Public()` + izin & `backoffice_refresh`).** Pasang `@Public()` bersama `@AuthSchemes('backoffice') @RequiresPermission(P) @PermissionScope({scope:'tenant'})`, atau `@AuthSchemes('backoffice_refresh')` bersama `@RequiresPermission(P) @PermissionScope({scope:'tenant'})`; jalankan `routePermissionViolations`. | Keduanya lolos (`[]`): `route-metadata.ts:84-108` tidak memeriksa `PUBLIC_ROUTE` (padahal `AuthGuard:57` meloloskan `@Public()` tanpa cek izin) dan mencocokkan `s.startsWith('backoffice')` sehingga `backoffice_refresh` lolos pemindai (runtime `AuthGuard:66` tetap 403). 0 route produksi terdampak. Harapan: tolak `@Public()` yang membawa `@RequiresPermission`/`@PermissionScope`, dan tolak `backoffice_refresh` berizin di pemindai. | backend-engineer |

## Perintah & ringkasan output
- Cluster uji: `SEDUHIN_PG_PORT=5476 SEDUHIN_PG_DATA=$TMPDIR/seduhin-pg-5476 bash infra/local-pg/local-pg.sh up` · `pnpm turbo run build --filter=@seduhin/api` · `migrate-cli.js` · `e1-cli.js` · API `:3076`.
- Uji keamanan CORE_IAM-010: `node --test --test-concurrency=1 tests/security/iam010-backoffice-permissions.security.test.mjs` → **13 test — 13 lulus, 0 gagal, 0 skip** (env kosong: **1 lulus, 12 skip dinamis**).
- Suite penuh CI: `API_PORT=3076 bash infra/ci/run-security-tests.sh` (7 file di `tests/security/`) → **83 test — 83 lulus, 0 gagal, 0 skip**.
- Vitest (unit & integrasi Postgres 5476): `route-metadata.test.ts` + `permission-registry.test.ts` (**8/8 lulus**) · `bo-permission.int.test.ts` + `outlet-profile.int.test.ts` + `shift-settings.int.test.ts` (**25/25 lulus**).
- Gerbang kualitas: `pnpm format:check`, `pnpm depcruise`, `eslint` file test baru, `pnpm turbo run lint typecheck test --filter='...[HEAD]'` — semua hijau; cluster Postgres 5476 dimatikan dan dihapus setelah selesai.

## Risiko belum teruji
- Route backoffice produksi bercakupan `{scope:'tenant'}` (mis. `CORE_CATALOG-002`) dan `{scope:'any_outlet'}` (mis. `CORE_IAM-007`) belum tersedia di `chore/ai-team-planning`; cakupan tersebut diuji lewat probe `appModule` nyata pada Postgres role `app` + RLS, bukan endpoint domain akhir.
- Tampilan sembunyi tombol & pesan 403 pada shell backoffice (AC6 FE) di perangkat fisik iPad Safari & tablet Android.
