import { z } from 'zod';

// CORE_IAM-001. Header `Authorization: Device <token>` (perangkat) atau `Bearer <accessToken>` (PIN).
export const AUTH_SCHEME = { device: 'Device', bearer: 'Bearer' } as const;

/** Izin E1 (seed). Daftar izin di respons tetap `string[]` agar izin baru tidak breaking. */
export const PERMISSION = {
  shiftOpen: 'shift.open',
  posOrderCreate: 'pos.order.create',
  posPaymentCash: 'pos.payment.cash',
} as const;

/** Zona waktu outlet (ERD `iam.outlet.timezone`): WIB/WITA/WIT. */
export const OutletTimezoneSchema = z.enum(['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura']);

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

export const PinLoginResponseSchema = z.object({
  accessToken: z.string().min(1),
  expiresIn: z.literal(ACCESS_TOKEN_TTL_SECONDS),
  user: z.object({
    id: z.uuid(),
    displayName: z.string().min(1),
    roleCode: z.string().min(1),
    permissions: z.array(z.string()),
  }),
});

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
export type DeviceTokenClaims = z.output<typeof DeviceTokenClaimsSchema>;
export type AccessTokenClaims = z.output<typeof AccessTokenClaimsSchema>;
