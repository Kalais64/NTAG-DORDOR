# Uji keamanan CORE_IAM-002 (PIN kasir: blokir beruntun, throttle perangkat, buka kunci)

**Keputusan: LULUS** (retest pasca `ccfd78a`, PR #73): `QA-I002-01` (Major), `QA-I002-02` & `QA-I002-03` (Minor) **tertutup**; 0 Blocker / 0 kebocoran lintas tenant. Uji awal **GAGAL** (basis `7f382b2`/`732421a`, cluster 5475, API :3075). Retest: basis `ccfd78a` di atas `1cd13a2` + `3053dc9` (chore dengan PR #69/#71/#79/#81 sudah merge), lalu di-rebase ke `ca54b2d` (PR #80) · Postgres 16 cluster sendiri port **5444** (5432/5433 tidak disentuh), role `app` NOBYPASSRLS · API `dist/main.js` :3444 lewat `infra/ci/run-security-tests.sh`, kunci Ed25519 + `LOGIN_LOG_HMAC_KEY` sementara runtime · jam asli.

## Skenario & hasil (`tests/security/iam002-pin-security.security.test.mjs` — BP-03.S1, BP-01.S5)
| Kasus | Awal | Retest `ccfd78a` | Catatan |
|---|---|---|---|
| Brute force PIN: 5 salah → 423 `PIN_LOCKED`, 10 → 423 `PIN_BLOCKED` + 1 audit; ganti perangkat K1↔K2, spoof `X-Forwarded-For`/`X-Real-IP`/`Forwarded`/`CF-Connecting-IP`, kapitalisasi `userId`, login staf lain tidak melewati batas; sukses <10 mereset | LULUS | **LULUS** | `userId` kini dinormalisasi lowercase (audit `entity_id` lowercase) |
| Balapan 10 gagal paralel saat hitungan 8 | LULUS | **LULUS** | Tepat 1× 401 + 9× 423, `pin_consecutive_failures = 10`, 1 audit `auth.pin_blocked` |
| Throttle perangkat (`auth.pin_device_max_failures = 20`) lintas staf/acak/tenant lain + spoof IP → 429 + `Retry-After`; K2 normal; paralel 1 audit | LULUS | **LULUS** | `entity_id` audit throttle menunggu PR #63 |
| `QA-I002-03` throttle saat `failed_count >= batas` & `blocked_until IS NULL` (batas diturunkan) | GAGAL | **LULUS** | Gagal berikutnya memasang tunda + tepat 1 audit |
| Input strict `POST /auth/pin` & perangkat `revoked`/`alg:none`/kunci palsu/skema salah | LULUS | **LULUS** | 400/401 tanpa mengubah counter maupun throttle |
| Buka kunci: Owner/Manager boleh, Kasir/Barista/izin dicabut 403, Device/backoffice/`disabled` 401, `reason` strict, 5× paralel 1 audit | LULUS | **LULUS** | Hierarki Manager→Owner menunggu PR #63 |
| Isolasi lintas tenant/outlet + RLS `app` (Rina→Joko 403 `USER_NOT_IN_OUTLET`; lintas tenant 404 tanpa audit; RLS `pin_device_throttle`, append-only `42501`) | LULUS | **LULUS** | 0 kebocoran lintas tenant |
| `QA-I002-01` self-unlock UUID lowercase & UPPERCASE | GAGAL | **LULUS** | Keduanya 403 `FORBIDDEN`, tanpa perubahan/audit |
| Kebocoran respons & timing: near vs far, lintas tenant vs acak vs `disabled` | LULUS | **LULUS** | Median 5×: near 33,2 / far 33,6 ms; unknown 3,2 / crossTenant 3,0 ms (C2) |
| `QA-I002-02` staf aktif tanpa PIN (`pin_hash IS NULL`) di `POST /auth/pin` | GAGAL | **LULUS** | 401 identik UUID tak dikenal, counter user tetap 0, throttle perangkat naik |
| Sesi kasir lama setelah PIN diblokir | LULUS | **LULUS** | access & refresh lama tetap 200 sesuai cakupan (C1) |
| Nol kebocoran PIN/`pin_hash`/token di `audit_log`, `outbox_event`, `idempotency_record`, log API | LULUS | **LULUS** | — |

## Temuan / Bug (pemilik: `backend-engineer`)
| ID | Tingkat | Kelas masalah & repro singkat | Perbaikan | Status |
|---|---|---|---|---|
| **QA-I002-01** | Major | Broken Access Control (cek identitas peka huruf): `POST /api/iam/users/{SELF_UUID_UPPERCASE}/pin-unlock` → 200 & membuka blokir PIN sendiri | `EntityIdSchema = z.uuid().toLowerCase()` (`contracts/common/http.ts:19`) via `PinUnlockParamsSchema` + pembanding tak peka huruf `pin-unlock.ts:34` | **Tertutup — ccfd78a (PR #73)** |
| **QA-I002-02** | Minor | User enumeration/mutasi state: staf aktif `pin_hash = NULL` → 401 `attemptsLeft: 4` & counter naik sampai 423 | `pin-login.ts:70` memperlakukan `pinHash === null` sama dengan tak dikenal | **Tertutup — ccfd78a (PR #73)** |
| **QA-I002-03** | Minor | Rate-limit bypass saat batas diturunkan: `failed_count = 20`, `blocked_until NULL` → gagal ke-21 tidak menunda | `pin-login.ts:218` `next >= maxFailures` + audit hanya bila `blocked_until` berubah (baris dikunci `FOR UPDATE`) | **Tertutup — ccfd78a (PR #73)** |

**Dampak perilaku dari fix (perlu diketahui FE/BA, bukan bug):** (1) staf tanpa PIN yang ditugaskan di outlet lain kini **401 `INVALID_CREDENTIALS`** (dulu 403 `USER_NOT_IN_OUTLET`) — staf ber-PIN lintas outlet tetap 403; (2) audit `auth.pin_device_throttled` `after.failedCount` = hitungan sebenarnya (bisa > batas), bukan konstanta batas; (3) `userId` path/body (`POST /auth/pin`, `pin-unlock`) dinormalisasi lowercase sehingga `audit_log.entity_id` selalu lowercase.

## Menunggu PR #63 & Catatan (sesuai story saat ini)
- **Menunggu PR #63 (masih OPEN):** (1) hierarki peran buka kunci `403 ROLE_HIERARCHY` (Manager membuka Owner + audit `rejected`); (2) `entity_id` audit `auth.pin_device_throttled` ke `id` baris `pin_device_throttle` (saat ini `device_id`). PR #63 menyentuh `pin-unlock.ts`/`pin-login.ts` yang sama: saat rebase wajib mempertahankan normalisasi & `>=` dari `ccfd78a`; uji ulang setelah merge.
- **C1 (Sesi lama pasca-blokir PIN):** `CORE_IAM-002` tidak mencabut `iam.auth_session` saat `pin_blocked_at` terisi, sehingga access (≤15 mnt) & refresh lama (≤16 jam) tetap 200. Bila sesi curian ingin diputus, perlu amandemen story + `lockFamily` terurut.
- **C2 (Tanpa dummy-hash untuk `!u`):** jalur tak dikenal/tanpa PIN tidak menjalankan argon2id (~3 ms vs ~33 ms). Lintas tenant vs acak vs `disabled` tetap identik; daftar staf ber-PIN memang publik bagi token `Device` via `GET /pos/staff`.

## Perintah & ringkasan output (retest)
- `git show ccfd78a --stat`: 7 file, +153/−21 (3 file API, 2 file kontrak, test `pin-block.int.test.ts` +96 & `iam.test.ts` +12).
- Di-rebase ke chore `ca54b2d` (head `ca20bb9`, termasuk PR #80). `run-security-tests.sh` suite keamanan penuh: **96/96 lulus, 0 gagal, 0 skip/todo** (supervisor, cluster 5445; CI run 48696209449 @`ca20bb9` 4 cek hijau); `iam002`: **12/12 lulus** (awal 9/12).
- Integrasi Vitest (5444): `pin-block` + `pin-login` + `tenant-isolation` **36/36 lulus** (awal 33 + 3 test regresi baru).
- Cluster 5444 dimatikan (`local-pg.sh down`, `pg_isready` no response), API 3444 berhenti (curl exit 7).
- **Risiko belum teruji:** PR #63 (OPEN) konflik di `pin-unlock.controller.ts` dan `pin-login.ts` (`countDeviceFailure`) — saat rebase #63 wajib pertahankan `>=`, `FOR UPDATE`, dan normalisasi lowercase; setelah #63 test `QA-I002-03` perlu memakai `throttleAudits` (`entity_id` = `id` baris `pin_device_throttle`), lalu uji ulang hierarki buka kunci · tampilan terkunci/diblokir/429 & modal buka kunci di iPad Safari & tablet Android fisik (FE AC6) belum teruji · login PIN offline (di luar scope).
