import { z } from 'zod';

import { TimestampSchema } from '../common/http.js';
import { OutletTimezoneSchema } from './outlet.js';

// CORE_IAM-004: buat outlet + event `OutletCreated` (`OutletTimezoneSchema` pindah ke sana, tetap diekspor di sini).
export * from './outlet.js';

// CORE_IAM-001. Header `Authorization: Device <token>` (perangkat) atau `Bearer <accessToken>` (PIN).
export const AUTH_SCHEME = { device: 'Device', bearer: 'Bearer' } as const;

/**
 * Kode izin (CORE_IAM-002): `<prefiks modul>.<aksi>`, prefiks = schema Postgres modul pendaftar (`iam` core-iam,
 * `pos` core-pos, `shift` core-shift, ...). Setiap izin bawaan wajib terdaftar di sini dan di registry modul
 * pemiliknya (API). Daftar izin di respons tetap `string[]` agar izin baru tidak breaking.
 */
export const PERMISSION = {
  // core-iam
  iamPinUnlock: 'iam.pin.unlock',
  // core-shift
  shiftOpen: 'shift.open',
  // core-pos
  posOrderCreate: 'pos.order.create',
  posPaymentCash: 'pos.payment.cash',
} as const;
export type Permission = (typeof PERMISSION)[keyof typeof PERMISSION];

/** Bentuk kode izin: huruf kecil/angka/garis bawah per segmen, minimal dua segmen (`iam.pin.unlock`). */
export const PermissionCodeSchema = z
  .string()
  .max(100)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);

/**
 * `GET /pos/staff`: staf aktif ber-PIN yang ditugaskan ke outlet perangkat, plus identitas outlet perangkat
 * (`timezone` untuk menampilkan jam buka kunci PIN dalam zona outlet, AC5).
 */
export const StaffListResponseSchema = z.object({
  outlet: z.object({
    code: z.string().min(1),
    name: z.string().min(1),
    timezone: OutletTimezoneSchema,
  }),
  staff: z.array(z.object({ id: z.uuid(), displayName: z.string().min(1) })),
});

/** `POST /auth/pin`. Strict: `tenantId`/`outletId` di body → 400 (tenant hanya dari token perangkat). */
export const PinLoginRequestSchema = z.strictObject({
  userId: z.uuid(),
  pin: z.string().regex(/^\d{6}$/),
});

export const ACCESS_TOKEN_TTL_SECONDS = 900;

/** Refresh token opaque sekali pakai (PLATFORM-005): 32 byte base64url = 43 karakter; klien simpan di IndexedDB. */
export const RefreshTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** `refreshExpiresAt` = batas pakai refresh token (lewat → login PIN ulang); refresh proaktif ±1 mnt sebelum `exp`. */
const PinSession = {
  accessToken: z.string().min(1),
  expiresIn: z.literal(ACCESS_TOKEN_TTL_SECONDS),
  refreshToken: RefreshTokenSchema,
  refreshExpiresAt: TimestampSchema,
};

/** `POST /auth/pin`: access token + refresh token (PLATFORM-005, wajib). */
export const PinLoginResponseSchema = z.object({
  ...PinSession,
  user: z.object({
    id: z.uuid(),
    displayName: z.string().min(1),
    roleCode: z.string().min(1),
    permissions: z.array(z.string()),
  }),
});

/**
 * `POST /auth/refresh` · `Authorization: Device <token perangkat yang sama dengan saat login>`. Strict: tenant/outlet
 * hanya dari token perangkat. 401 `UNAUTHENTICATED` (token tak dikenal/kedaluwarsa/dipakai ulang/staf nonaktif →
 * `/pos/login` dengan keranjang utuh), `DEVICE_REVOKED`/`DEVICE_INVALID` (perangkat). Satu permintaan sekaligus
 * (single-flight); kirim ulang token yang sama dalam beberapa detik setelah respons hilang diterima sekali.
 */
export const RefreshRequestSchema = z.strictObject({ refreshToken: RefreshTokenSchema });
export const RefreshResponseSchema = z.object(PinSession);

/** `POST /auth/logout` (tombol Kunci) · header `Device` → 204, idempoten (token tak dikenal tetap 204). */
export const LogoutRequestSchema = z.strictObject({ refreshToken: RefreshTokenSchema });

/**
 * Klaim payload JWT (tanpa rahasia; tanda tangan hanya diverifikasi server). FE boleh membaca `tid`/`oid`
 * token perangkat untuk mendeteksi pergantian outlet (CORE_POS-003), bukan untuk otorisasi.
 */
const JwtTimes = { iat: z.int().optional(), exp: z.int().optional() };

export const DeviceTokenClaimsSchema = z.object({
  typ: z.literal('device'),
  tid: z.uuid(),
  oid: z.uuid(),
  did: z.uuid(),
  ver: z.int().positive(),
  ...JwtTimes,
});

export const AccessTokenClaimsSchema = z.object({
  kind: z.literal('pos_pin'),
  sub: z.uuid(),
  tid: z.uuid(),
  oid: z.uuid(),
  did: z.uuid(),
  ver: z.int().positive(),
  ...JwtTimes,
});

export type OutletTimezone = z.output<typeof OutletTimezoneSchema>;
export type StaffListResponse = z.output<typeof StaffListResponseSchema>;
export type PinLoginRequest = z.output<typeof PinLoginRequestSchema>;
export type PinLoginResponse = z.output<typeof PinLoginResponseSchema>;
export type RefreshRequest = z.output<typeof RefreshRequestSchema>;
export type RefreshResponse = z.output<typeof RefreshResponseSchema>;
export type LogoutRequest = z.output<typeof LogoutRequestSchema>;
export type DeviceTokenClaims = z.output<typeof DeviceTokenClaimsSchema>;
export type AccessTokenClaims = z.output<typeof AccessTokenClaimsSchema>;
