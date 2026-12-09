import { z } from 'zod';

import { TimestampSchema } from '../common/http.js';

// CORE_IAM-005: login backoffice (akun global), pilih tenant, sesi backoffice. Tenant hanya dari token/tiket bertanda
// tangan server, tidak pernah dari body (QA-E3-02): pilihan brand = tiket per tenant (klaim `tid`) dengan `jti` yang sama.

/** Pesan tunggal 401 `LOGIN_FAILED` login backoffice (email tak dikenal / sandi salah / terkunci / nonaktif). */
export const BACKOFFICE_LOGIN_FAILED_MESSAGE =
  'Email atau kata sandi salah. Setelah beberapa kali gagal, akun dikunci sementara.';

/** Email dinormalkan (trim + huruf kecil) sebelum validasi; sandi 1–128 karakter (dinormalkan NFC di server). */
export const BackofficeLoginRequestSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(1).max(128),
});

/** JWT bertanda tangan server (tiket login, refresh token backoffice). FE memperlakukannya opaque. */
export const SignedTokenSchema = z.jwt();

const BACKOFFICE_ACCESS_TTL_SECONDS = 900;

/** Sesi backoffice: access token 15 mnt (simpan di memori) + refresh token JWT (simpan di IndexedDB). */
export const BackofficeSessionSchema = z.object({
  accessToken: z.string().min(1),
  expiresIn: z.literal(BACKOFFICE_ACCESS_TTL_SECONDS),
  refreshToken: SignedTokenSchema,
  refreshExpiresAt: TimestampSchema,
});

/** `POST /auth/login` 200: sesi langsung (1 keanggotaan) atau pilih brand (>1). */
export const BackofficeLoginResponseSchema = z.discriminatedUnion('next', [
  BackofficeSessionSchema.extend({ next: z.literal('session') }),
  /** Satu `loginTicket` per brand; semuanya berbagi satu `jti` sekali pakai (memakai satu = semua hangus). */
  z.object({
    next: z.literal('select_tenant'),
    tenants: z
      .array(
        z.object({ tenantId: z.uuid(), name: z.string().min(1), loginTicket: SignedTokenSchema }),
      )
      .min(2),
  }),
]);

/**
 * `POST /auth/select-tenant` · body = tiket brand pilihan (5 mnt sejak login, sekali pakai). 200 = `BackofficeSessionSchema`;
 * 401 `UNAUTHENTICATED` tiket tidak sah/terpakai/kedaluwarsa; 403 `NOT_A_MEMBER` keanggotaan dicabut sejak login.
 */
export const SelectTenantRequestSchema = z.strictObject({ loginTicket: SignedTokenSchema });

/** `GET /bo/me` · `Bearer <access token backoffice>`. Izin per outlet; outlet tanpa penugasan tidak muncul. */
export const BackofficeMeResponseSchema = z.object({
  user: z.object({ id: z.uuid(), displayName: z.string().min(1) }),
  account: z.object({ email: z.email() }),
  tenant: z.object({
    id: z.uuid(),
    name: z.string().min(1),
    status: z.enum(['trial', 'active', 'suspended', 'closed']),
  }),
  outlets: z.array(
    z.object({
      id: z.uuid(),
      code: z.string().min(1),
      name: z.string().min(1),
      status: z.enum(['setup', 'active', 'temporarily_closed', 'closed']),
      roleCode: z.string().min(1),
      permissions: z.array(z.string()),
    }),
  ),
});

const JwtTimes = { iat: z.int().optional(), exp: z.int().optional() };

/** Access token backoffice: tanpa `oid`/`did`; ditolak endpoint POS (dan token PIN ditolak endpoint backoffice). */
export const BackofficeAccessClaimsSchema = z.object({
  kind: z.literal('backoffice'),
  sub: z.uuid(),
  tid: z.uuid(),
  aid: z.uuid(),
  ...JwtTimes,
});

/** Tiket login 5 mnt; `tid` hanya pada tiket pilih brand (`changeTicket` tanpa `tid`). Ditolak sebagai Bearer. */
export const LoginTicketClaimsSchema = z.object({
  typ: z.literal('login_ticket'),
  aid: z.uuid(),
  tokenVersion: z.int().positive(),
  jti: z.uuid(),
  tid: z.uuid().optional(),
  ...JwtTimes,
});

/** Refresh token backoffice (server menyimpan SHA-256 seluruh token); `sid` = family sesi, `jti` acak 32 byte. */
export const BackofficeRefreshClaimsSchema = z.object({
  typ: z.literal('refresh'),
  kind: z.literal('backoffice'),
  tid: z.uuid(),
  aid: z.uuid(),
  sid: z.uuid(),
  jti: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  ...JwtTimes,
});

export type BackofficeLoginRequest = z.output<typeof BackofficeLoginRequestSchema>;
export type BackofficeLoginResponse = z.output<typeof BackofficeLoginResponseSchema>;
export type BackofficeSession = z.output<typeof BackofficeSessionSchema>;
export type SelectTenantRequest = z.output<typeof SelectTenantRequestSchema>;
export type BackofficeMeResponse = z.output<typeof BackofficeMeResponseSchema>;
export type BackofficeAccessClaims = z.output<typeof BackofficeAccessClaimsSchema>;
export type LoginTicketClaims = z.output<typeof LoginTicketClaimsSchema>;
export type BackofficeRefreshClaims = z.output<typeof BackofficeRefreshClaimsSchema>;
