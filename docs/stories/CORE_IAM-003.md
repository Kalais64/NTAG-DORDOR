# CORE_IAM-003 — Tolak token staf yang dinonaktifkan atau dicabut dari outlet (cek per request)
**Modul:** CORE_IAM (+ AuthGuard & port `UserStatusPort` di `platform/auth`) · **BP:** BP-01.S5, BP-03.S1; BR-01-9, BR-01-11
· **Estimasi:** ≤0,5 hari agen · **Status:** Draf — menunggu review supervisor
**Dependensi:** CORE_IAM-001 (AuthGuard, `DeviceStatusPort`) · **Wajib di-merge paling lambat bersama** G1-6 (fitur nonaktifkan staf /
ubah penugasan outlet) · **Konteks (≤5):** `CLAUDE.md`, `BP-01` (BR-01-9), `ERD.md` §3–4, `CORE_IAM-001.md`, `E1-seed.md`.

**User story:** Sebagai Owner, saat saya menonaktifkan staf yang keluar atau mencabutnya dari outlet, saya ingin sesinya di tablet
langsung tidak berlaku pada aksi berikutnya, bukan menunggu token 15 menit habis, agar mantan staf tidak bisa membuat order atau membuka laci.

## Aturan
- AuthGuard, untuk setiap request ber-skema `Bearer` yang membawa `sub` (access token PIN; nanti juga token backoffice), memanggil
  `UserStatusPort.check(ctx, userId, outletId)` setelah cek perangkat. Port didefinisikan di `platform/auth` (token DI) dan diimplementasikan
  core-iam (`UserStatusAdapter`, didaftarkan di `core-iam.module.ts`), pola sama dengan `DeviceStatusPort`; `platform/` tetap tidak mengimpor modul.
  AuthGuard gagal saat startup bila port belum terdaftar.
- `active` hanya bila `iam.user.status = active` **dan** ada `user_outlet_role` untuk outlet token atau semua outlet (`outlet_id` kosong).
  Selain itu → 401 `UNAUTHENTICATED` (pesan umum, alasan hanya di log), sehingga FE kembali ke daftar staf; tidak diaudit (bukan aksi pengguna).
- Satu query berindeks dalam `withTenant` konteks token, **tanpa cache** (efek langsung); request token perangkat saja (`GET /pos/staff`
  dengan `Device`, `POST /auth/pin`) tidak memanggil port. NFR: tambahan ≤1 query per request, p95 tambahan ≤5 ms di DB lokal.
- Login PIN staf nonaktif tetap 401 `INVALID_CREDENTIALS` tanpa menghitung (CORE_IAM-001); staf nonaktif tidak muncul di `GET /pos/staff`.
- Saat `auth_session` hadir (refresh token, F1-PLT-1), menonaktifkan staf mencabut semua sesinya (`revoked`) dalam transaksi yang sama.
- Mengaktifkan kembali staf: token lama yang belum kedaluwarsa (≤15 mnt) berlaku lagi; diterima karena masa token pendek.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Given** Sari memegang access token valid di A·SNP·K1 **When** status Sari diubah `disabled` (fixture SQL; G1-6 lewat UI) lalu Sari memanggil `GET /pos/catalog` **Then** 401 `UNAUTHENTICATED` pada request pertama berikutnya; `POST /pos/orders` dengan `Idempotency-Key` → 401, tanpa order, payment, outbox, maupun `idempotency_record` | `auth-guard.user-status` |
| AC2 | **Given** penugasan Sari ke SNP dihapus **When** Sari memanggil `GET /shifts/current` **Then** 401; Rina (Owner, `outlet_id` kosong) di perangkat yang sama tetap 200 | `auth-guard.user-outlet` |
| AC3 | **Isolasi tenant.** **Given** Dewi (B) dinonaktifkan **Then** Sari (A, PIN sama) tetap 200; adapter dalam `withTenant(A)` untuk `userId` Dewi → `inactive` (RLS tidak melihat baris B), jadi token yang klaim `tid`-nya tidak cocok dengan pemilik `sub` selalu ditolak | `user-status.adapter.tenant-isolation` |
| AC4 | **Given** Sari nonaktif **When** `GET /pos/staff` dengan token perangkat **Then** 200 tanpa Sari (port tidak dipanggil); `POST /auth/pin` Sari → 401 `INVALID_CREDENTIALS`, `pin_failed_count` tetap. **Given** port tidak terdaftar **Then** aplikasi gagal start | `auth-guard.user-status`, `app.bootstrap` |
| AC5 | **Given** keranjang berisi item di Chrome Android dan Safari iPad **When** request mendapat 401 karena staf dinonaktifkan **Then** POS kembali ke `/pos/login` dengan keranjang utuh (perilaku CORE_POS-003 AC4) dan nama staf itu tidak tampil lagi; smoke di kedua profil | `e2e/pos-user-disabled.spec.ts` |

## Sketsa kontrak
| Unit | Bentuk |
|---|---|
| Port `platform/auth` | `UserStatusPort.check(ctx, userId, outletId) → 'active' \| 'inactive'` (token DI `USER_STATUS_PORT`) |
| Galat | 401 `UNAUTHENTICATED` (kode yang sudah ada; tidak ada kode baru) |
| Endpoint / event | tidak ada yang baru |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| iam.user | baca `status` per request (PK) | tenant |
| iam.user_outlet_role | baca penugasan (unik `tenant_id, user_id, outlet_id`) | outlet |
| iam.auth_session | tulis `revoked` saat staf dinonaktifkan (setelah F1-PLT-1) | tenant |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR tunggal (±120 baris non-test) | Port + pemanggilan di AuthGuard, `UserStatusAdapter`, registrasi modul, test AC1–4 | `apps/api/src/platform/auth/`, `apps/api/src/modules/core-iam/` |
| FE (±20 baris) | Pastikan jalur 401 di semua layar POS kembali ke login tanpa kehilangan keranjang; smoke AC5 | `apps/staff/src/features/auth/`, `apps/staff/e2e/` |
| QA | Token staf nonaktif di semua endpoint Bearer, balapan nonaktif vs request berjalan | `tests/security/` |

**Di luar scope:** UI nonaktifkan staf & ubah penugasan (G1-6), refresh token (F1-PLT-1), flag order offline dari staf yang sudah nonaktif
(story sinkron offline), versi token per user.
