# PLATFORM-003 — Interceptor idempotensi (`Idempotency-Key` + respons tersimpan)
**Modul:** lapisan platform (`platform/idempotency`) · **BP:** BP-04.S5, S10; BR-04-10 · **Estimasi:** ≤1 hari agen · **Status:** Approved
**Dependensi:** PLATFORM-001 (`platform.idempotency_record`) · **Dibutuhkan oleh:** CORE_POS-002
**Konteks (≤5):** `CLAUDE.md` (aturan wajib), `ARCHITECTURE.md` §5–7, `docs/data/ERD.md` §4, `BP-04` (BR-04-10).

**User story:** Sebagai kasir, bila saya mengetuk "Bayar" dua kali atau jaringan putus lalu POS mengirim ulang, saya ingin server
mengembalikan hasil yang sama, bukan membuat transaksi kedua.

## Aturan
- Dipasang per handler lewat dekorator `@Idempotent(scope)`; header `Idempotency-Key` wajib, harus UUIDv7. Rekaman unik
  (`tenant_id`, `key`), `request_hash` = hash body kanonik + scope, simpan 30 hari (aturan sistem).
- Rekaman ditulis **dalam transaksi yang sama** dengan efek handler. Hanya respons 2xx yang disimpan; respons 4xx tidak menulis
  apa pun (handler tidak boleh punya efek sebelum validasi bisnis lolos). 5xx → transaksi batal, kunci boleh dipakai ulang.
- **Dilarang** dipakai pada handler yang punya efek di luar DB (mis. membuat tagihan QRIS di provider): handler semacam itu memakai
  status `in_progress` + rekonsiliasi provider (story QRIS). Dekorator menolak saat startup bila handler ditandai `@ExternalEffect`.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** handler uji `@Idempotent('test.create')` yang menulis 1 baris + 1 outbox event **When** kunci K dikirim 2× dengan body sama **Then** respons kedua identik (status + body) dengan header `Idempotent-Replayed: true`; tetap 1 baris dan 1 event | `idempotency.replay` |
| AC2 | **Given** kunci K sudah selesai **When** body berbeda **Then** 422 `IDEMPOTENCY_KEY_REUSED`; **When** header kosong atau bukan UUIDv7 **Then** 400 `IDEMPOTENCY_KEY_INVALID` | `idempotency.key-rules` |
| AC3 | **Given** 2 permintaan paralel kunci K **Then** handler berjalan tepat 1×; permintaan lain menerima respons replay atau 409 `IDEMPOTENCY_IN_PROGRESS` | `idempotency.concurrency` |
| AC4 | **Given** handler membalas 422 untuk body pertama **When** kunci K dikirim lagi dengan body yang sudah diperbaiki **Then** diproses normal (4xx tidak tersimpan); **Given** handler melempar galat 5xx **Then** tidak ada rekaman, kunci bisa dipakai ulang | `idempotency.errors-not-stored` |
| AC5 | **Given** tenant A memakai kunci K **When** tenant B memakai kunci K yang sama **Then** B diproses sebagai permintaan baru dan tidak pernah menerima respons A; `withTenant(B)` tidak melihat rekaman A | `idempotency.tenant-isolation` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| Header request | `Idempotency-Key: <uuidv7>` (Zod `z.uuid({ version: 'v7' })` di `packages/contracts/src/common/`) |
| Header respons replay | `Idempotent-Replayed: true` |
| Galat | `{ code: 'IDEMPOTENCY_KEY_INVALID' \| 'IDEMPOTENCY_KEY_REUSED' \| 'IDEMPOTENCY_IN_PROGRESS', message }` |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| platform.idempotency_record | insert `in_progress` → `completed` + `response_status`, `response_body`; baca untuk replay | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE | Dekorator + interceptor Nest, hash kanonik, handler uji khusus test, 5 test | `apps/api/src/platform/idempotency/`, `packages/contracts/src/common/` |
| FE | — (aturan pemakaian kunci di klien: CORE_POS-003) | — |
| DevOps | — | — |

**Di luar scope:** pembersihan rekaman kedaluwarsa (job pg-boss), sinkron offline, idempotensi webhook provider.
