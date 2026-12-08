# PLATFORM-009 — Matrix modul + katalog event (contracts), `outlet_module`, ModuleGuard `@RequiresModule`
**Modul:** `packages/contracts` + lapisan platform (`platform/modules`) · **BP:** BP-01.S4; BR-01-3, BR-01-4 · **Backlog:** F1-PLT-5 (ADR-001 §3)
· **Estimasi:** ≤1 hari agen · **Status:** Approved (#17)
**Dependensi:** PLATFORM-006 (registry event, `RelayPublished`), PLATFORM-007 (pembungkus handler) · **Dibutuhkan oleh:** PLATFORM-010
(aktivasi, di-merge langsung sesudahnya), G1-4 (pendengar pertama), semua endpoint MOD_KDS/MOD_TABLE_QR
**Konteks (≤5):** `CLAUDE.md`, `adr/0001-outbox-relay-event-rules.md`, `processes/README.md` (matrix + katalog event), `ARCHITECTURE.md` §2/§4–5, `ERD.md` §3–4.

**User story:** Sebagai platform, saya menolak endpoint dan handler modul opsional yang tidak aktif di outlet itu, dan aturan dependensi
modul tertulis di satu tempat yang diuji mesin, agar modul bisa dinyalakan per kafe tanpa deploy dan tanpa siklus.

## Aturan
- **Matrix = satu sumber** `packages/contracts/src/modules/`: `MODULES` (inti: `CORE_IAM, CORE_CATALOG, CORE_POS, CORE_SHIFT, CORE_DEVICE,
  CORE_REPORT`; opsional Fase 1: `MOD_TABLE_QR, MOD_KDS`; Fase 2–3 tercatat `available: false`), `EDGES` (`requires` →, `listens` ⇢, `core`
  = izin facade antar inti, `reads_view` = core-report ⇒ view) persis tabel `processes/README.md` + ARCH §2, dan `configSchema` per modul (bawaan `{}`).
- **Katalog event:** story ini hanya menambah field `listeners: ModuleCode[]` (bawaan `[]`) ke setiap entri `EVENT_REGISTRY` (PLATFORM-006),
  plus skema `OutletModuleEnabled@1`/`OutletModuleDisabled@1` (pemancar `platform`, dipakai PLATFORM-010). `platform` sebagai pemancar boleh
  didengar semua modul. Skema `OutletCreated@1` didefinisikan CORE_IAM-004; pendengarnya (`CORE_POS`, `CORE_SHIFT`) ditambahkan CORE_POS-004
  bersama handlernya.
- **Test mesin (contracts):** gagal bila (a) graf gabungan bersiklus; (b) ada pemancar→pendengar tanpa tepi pendengar→pemancar; (c) modul inti
  punya tepi ke modul opsional; (d) `requires` menunjuk modul `available: false` dari modul `available: true`.
- **Startup API gagal** bila handler terdaftar (PLATFORM-007) untuk pasangan (event, modul) yang tidak ada di `listeners`.
- **`platform.outlet_module`** (`tenant_id`, `outlet_id`, `module`, `enabled`, `config`): hanya modul opsional; tidak ada baris = nonaktif; modul inti
  selalu aktif tanpa baris. `app` SELECT/INSERT/UPDATE, tanpa DELETE (riwayat di audit). Penulisnya hanya PLATFORM-010.
- **ModuleGuard** global setelah AuthGuard: `@RequiresModule('MOD_X')` → outlet dari principal (Fase 1 hanya principal token POS/perangkat
  ber-`oid`; backoffice tanpa `oid` → G1-2) → modul nonaktif → 403 `MODULE_INACTIVE`
  (sebelum controller, tanpa efek, tanpa `idempotency_record`). Cache per (tenant, outlet) 60 dtk (aturan sistem), dibuang saat
  `RelayPublished` membawa `OutletModuleEnabled/Disabled` outlet itu. Invalidasi ini hanya terjadi di instance yang menjalankan relay
  (Fase 1 = satu instance); untuk API >1 instance, invalidasi lintas instance mengikuti ARCH §9 (LISTEN/NOTIFY) — sampai itu, instance
  lain bergantung pada TTL 60 dtk.
- **Facade platform** `ModuleStatus.isEnabled(tx, outletId, module)` (inti → selalu `true`). Pembungkus handler PLATFORM-007 kini menerima
  handler modul opsional: modul nonaktif di `event.outlet_id` → `processed_event.outcome = skipped_module_inactive`, handler tidak jalan; mengaktifkan
  modul nanti tidak memproses ulang (BR-01-4).
- `GET /outlets/:outletId/modules` (`Bearer`/`Device`, `oid` sama) → status semua modul opsional `available` + `config`, untuk menyembunyikan UI.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** matrix sesuai README **Then** test lulus; **When** fixture menambah tepi `CORE_POS → MOD_KDS`, siklus `MOD_KDS → MOD_TABLE_QR → MOD_KDS`, atau pendengar `MOD_KDS` untuk event `MOD_TABLE_QR` tanpa tepi **Then** masing-masing gagal dengan pesan yang menyebut tepi | `modules.matrix.test.ts`, `events.catalog.test.ts` |
| AC2 | **Given** endpoint uji `@RequiresModule('MOD_KDS')` dan `outlet_module` A·SNP KDS `enabled=false` (fixture `forSeed`) **When** dipanggil dengan token A·SNP **Then** 403 `MODULE_INACTIVE`; setelah baris diubah `true` dan `OutletModuleEnabled` terbit **Then** request berikutnya 200 tanpa menunggu 60 dtk; tanpa event, berlaku ≤60 dtk | `module-guard.e2e` |
| AC3 | **Isolasi tenant.** **Given** KDS aktif di B·SNP dan nonaktif di A·SNP **When** token A·SNP memanggil endpoint KDS **Then** 403; cache A tidak terisi dari baris B; `withTenant(A)` tidak melihat `outlet_module` B; `GET /outlets/<outlet B>/modules` dengan token A → 404 | `module-guard.tenant-isolation` |
| AC4 | **Given** handler uji `mod-kds.test` untuk `OrderPaid@1` dan KDS nonaktif di A·SNP **When** `OrderPaid` A·SNP terbit **Then** handler tidak jalan, `processed_event.outcome = skipped_module_inactive`; KDS diaktifkan lalu job lama dikirim ulang → tetap tidak jalan; handler terdaftar untuk pasangan di luar `listeners` → startup gagal | `worker.module-skip`, `app.bootstrap` |
| AC5 | **Given** KDS aktif di A·SNP **When** POS di Chrome Android dan Safari iPad memuat `GET /outlets/:id/modules` **Then** menu KDS tampil; nonaktif → tidak tampil (smoke kedua profil) | `e2e/modules-visibility.spec.ts` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| contracts | `ModuleCodeSchema`, `MODULES`, `EDGES`, `moduleConfigSchema(code)`, `EVENT_REGISTRY[*].listeners`, `OutletModuleEnabledV1/DisabledV1 {outletId, module}` (skema `OutletCreatedV1` di CORE_IAM-004) |
| Galat | 403 `MODULE_INACTIVE` (baru di `ERROR_STATUS`) |
| `GET /outlets/:outletId/modules` | 200 `{ modules: [{ code, enabled, config }] }` · 404 `NOT_FOUND` |
| Dekorator / facade | `@RequiresModule(code)` · `ModuleStatus.isEnabled(tx, outletId, code)` (di `platform/modules`, boleh dipakai modul) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.outlet_module (baru: migrasi + RLS + GRANT) | baca (guard, handler, endpoint) | outlet |
| platform.processed_event (+kolom `outcome`) | tulis | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 kontrak (±180 baris non-test) | Matrix, field `listeners`, skema `OutletModuleEnabled/Disabled`, `MODULE_INACTIVE`, test AC1 | `packages/contracts/src/modules/`, `packages/contracts/src/events/`, `packages/contracts/src/common/http.ts` |
| BE · PR 2 (±200 baris non-test) | Migrasi `outlet_module` + `outcome` (±40), ModuleGuard + dekorator + cache + invalidasi (±80), `ModuleStatus` + cek di pembungkus + cek startup (±50), endpoint modul (±30), test AC2–4 | `apps/api/drizzle/`, `apps/api/src/platform/modules/`, `apps/api/src/platform/jobs/` |
| FE · PR 3 (±60 baris non-test) | Query modul aktif + sembunyikan rute/menu modul nonaktif, smoke AC5 | `apps/staff/src/features/modules/`, `apps/staff/e2e/` |

**Di luar scope:** menulis `outlet_module` (PLATFORM-010), toggle backoffice (ditunda), skema `config` MOD_TABLE_QR (story QR), izin modul
opsional di core-iam (story modulnya).
