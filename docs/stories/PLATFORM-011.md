# PLATFORM-011 — Audit: satu penulis `audit.record`, katalog action, redaksi rahasia, append-only teruji
**Modul:** lapisan platform (`platform/audit`) · **BP:** BP-01.S3/S4/S5, BP-03.S1, BP-04.S4/S8/S9, BP-09.S10; BR-01-8 · **Backlog:** F1-PLT-6
· **Estimasi:** ≤0,5 hari agen · **Status:** Approved (#17)
**Dependensi:** PLATFORM-001 (`audit_log` + GRANT) · **Dibutuhkan oleh:** PLATFORM-005, CORE_IAM-004, PLATFORM-010, dan semua story yang
mengaudit (void, refund, selisih kas, ubah harga, ubah hak akses, setelan G1-5/G1-5b, G1-9, G1-11); pemanggil yang sudah ada dipindah di story ini
**Konteks (≤5):** `CLAUDE.md` (aturan audit), `BP-01` (BR-01-8), `ERD.md` §4–5, `adr/0002-security-definer-functions.md`, `CORE_IAM-001.md`.

**User story:** Sebagai Owner dan operator, saya ingin setiap aksi sensitif tercatat dengan bentuk yang sama (siapa, di outlet mana, apa,
sebelum/sesudah, alasan), tanpa rahasia ikut tersimpan dan tanpa bisa diubah, agar sengketa kas dan perubahan hak akses bisa ditelusuri 10 tahun.

## Aturan
- **Satu penulis:** `audit.record(tx, { action, entityType, entityId, before?, after?, reason?, approvedBy?, result? }, { outletId? })` di
  `platform/audit`. `tenant_id`, `outlet_id`, `actor_user_id`, `actor_device_id` diisi dari `TenantContext` tx; `actor_label` hanya dari sumber
  non-pengguna (`platform-cli`, `job:<nama>`). Ditulis dalam transaksi pemanggil (audit dan perubahan commit/rollback bersama).
- **`outletId` eksplisit** — aturan sama dengan `outbox.add` (PLATFORM-006): hanya dipakai bila konteks tidak punya outlet (CLI `forOperator`,
  job `forJob`); konteks punya outlet dan `outletId` berbeda → galat sebelum commit.
- **Katalog action** `platform/audit/actions.ts` (satu sumber, `as const`): nama, `entityType`, wajib `reason`?, wajib `before`/`after`?,
  `writer: 'app' | 'sys_fn'`. Action tak terdaftar, field wajib kosong, atau action `writer: 'sys_fn'` lewat `audit.record` → galat sebelum commit.
  **Isi awal = action yang sudah dipakai di `apps/api` saat PR dibuka** (per 2026-12-05: `auth.pin_locked` di `core-iam/application/pin-login.ts`;
  `tenant.provision` di SQL `0005_provision_tenant_fn.sql`, `writer: 'sys_fn'`). Story berikutnya menambah action-nya sendiri sebagai bagian
  AC-nya (CORE_IAM-002 `auth.pin_*`, PLATFORM-005 `auth.refresh_reuse`, CORE_IAM-004 `outlet.create` + `tenant.resolve`, PLATFORM-010 `module.*`).
- **Redaksi per segmen nama kunci:** setiap kunci `before`/`after` (bertingkat) dipecah menjadi segmen (batas camelCase, `_`, `-`, `.`), huruf
  kecil. Kunci disamarkan (`"[redacted]"`, seluruh nilainya) bila **segmen terakhir** — atau gabungan dua segmen terakhir — ada di daftar tetap
  {`password`, `pin`, `secret`, `token`, `credential`, `apikey`, `hash`} (bentuk jamak `-s`/`-es` ikut). Kredensial pembayaran tidak pernah dikirim ke
  `audit.record` (pemanggil hanya mencatat `credentialId`). Ukuran `before`+`after` ≤16 KB (aturan sistem), lebih besar → galat (pemanggil meringkas).
- **Append-only:** `app` hanya SELECT + INSERT (sudah); test katalog menegaskan tidak ada UPDATE/DELETE/TRUNCATE untuk `app`, `sys_relay`,
  `sys_fn`, `sys_boss`. Simpan ≥10 tahun (UU KUP [S16]): tidak ada job hapus.
- **Penegakan:** test sumber (pola `MINT_ALLOWED`) gagal bila `insert(auditLog)` ada di luar `platform/audit/`. Fungsi `sys_fn` di SQL
  (provisioning PLATFORM-004, resolver CORE_IAM-004) tetap menulis langsung (tidak terjangkau TS) dan diuji di story masing-masing.
- Pemanggil yang ada saat merge dipindah ke `audit.record` (login PIN CORE_IAM-001, dan CORE_IAM-002 bila sudah merge).

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** konteks token A·SNP·K1 user Sari **When** `audit.record(tx, {action: 'auth.pin_locked', …})` **Then** satu baris dengan `tenant_id` A, `outlet_id` SNP, `actor_user_id` Sari, `actor_device_id` K1, `result=ok`; transaksi rollback → 0 baris | `audit.record.context` |
| AC2 | **Given** `after = {pin: '1', newPin: '2', pin_hash: 'h', refresh_token: 't', refreshTokens: ['t'], nested: {apiKey: 'x', api_key: 'y', clientSecret: 'z', note: 'ok'}, pinStatus: 'locked', token_version: 3, shipping: 'x', opinion: 'y', hashtag: 'z'}` **Then** tersimpan dengan `pin`, `newPin`, `pin_hash`, `refresh_token`, `refreshTokens`, `apiKey`, `api_key`, `clientSecret` = `"[redacted]"`; `note`, `pinStatus`, `token_version`, `shipping`, `opinion`, `hashtag` utuh. Action tak terdaftar, `reason` wajib kosong, action `tenant.provision` (`sys_fn`), atau ukuran >16 KB → galat, transaksi bisnis gagal | `audit.record.redaction`, `audit.record.validation` |
| AC3 | **Isolasi tenant.** **Given** `withTenant(A)` **When** mencatat audit **Then** `tenant_id` = A walau `entityId` milik B; `withTenant(B)` tidak melihat baris A; `actor_label` tidak bisa diisi dari konteks token. **Given** konteks `forOperator(A)` + `outletId: SNP` **Then** `outlet_id` SNP; konteks token A·SNP + `outletId: KMG` → galat | `audit.record.tenant-isolation`, `audit.record.outlet` |
| AC4 | **Given** katalog Postgres **Then** `audit_log` tanpa UPDATE/DELETE/TRUNCATE untuk `app`/`sys_relay`/`sys_fn`/`sys_boss`; sebagai `app`, `UPDATE`/`DELETE` baris sendiri ditolak (bukan 0 baris); test sumber gagal bila `insert(auditLog)` di luar `platform/audit/` | `rls-catalog.int.test.ts` (diperluas), `audit-writers.test.ts` |
| AC5 | **Given** pemanggil lama dipindah **Then** test login PIN CORE_IAM-001 (dan CORE_IAM-002 bila sudah merge: lockout, blokir, buka kunci, throttle) tetap lulus tanpa diubah, dengan baris audit identik kecuali kolom yang kini terisi otomatis | test CORE_IAM-001/002 yang ada |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| `platform/audit` | `audit.record(tx, entry, { outletId? }) → { auditId }` · `AUDIT_ACTIONS` · `AuditAction` (union nama) · `redactSecrets(obj)` (murni, diuji tabel) |
| Endpoint / event | tidak ada (layar audit di backoffice ditunda, FEATURES B12) |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.audit_log | tulis (satu pintu); tanpa perubahan skema | tenant (+outlet) |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±190 baris non-test) | `audit.record` + `outletId` + katalog + redaksi per segmen (±130), pindah pemanggil (±30), perluas test katalog + test sumber (test), test AC1–5 | `apps/api/src/platform/audit/`, pemanggil di `apps/api/src/modules/core-iam/` |
| FE / DevOps | — | — |

**Di luar scope:** layar/ekspor audit untuk Owner (B12), CLI baca audit, audit di fungsi SQL `sys_fn` (story fungsinya), arsip audit dingin.
