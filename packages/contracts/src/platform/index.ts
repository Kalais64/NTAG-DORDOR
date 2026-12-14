import { z } from 'zod';

import { TimestampSchema } from '../common/http.js';
import { singleLineText } from '../common/text.js';

// PLATFORM-004. Provisioning tenant lewat CLI operator (tanpa HTTP); fungsi `platform.provision_tenant` (ADR-002)
// adalah validator berwenang. Aturan di sini dicerminkan di SQL dan diuji paritasnya (provision-tenant.int.test.ts).

export const TENANT_CODE_PATTERN = /^[A-Z0-9]{2,12}$/;

/** Bentuk argumen CLI: semua wajib, kunci asing ditolak. Isi divalidasi fungsi SQL agar penolakan teraudit. */
export const ProvisionTenantArgsSchema = z.strictObject({
  code: z.string().trim().toUpperCase(),
  name: z.string().trim(),
  ownerEmail: z.string().trim(),
  ownerName: singleLineText(60),
  note: z.string().trim(),
});

/** Aturan isi (cermin validasi fungsi SQL). */
export const ProvisionTenantInputSchema = z.strictObject({
  code: z.string().regex(TENANT_CODE_PATTERN),
  name: z.string().trim().min(1).max(80),
  ownerEmail: z.email().max(254),
  ownerName: singleLineText(60),
  note: z.string().trim().min(1).max(200),
});

export const ProvisionRejectCodeSchema = z.enum([
  'RATE_LIMITED',
  'VALIDATION',
  'TENANT_ID_MISMATCH',
  'TENANT_CONFLICT',
]);

/** Keluaran stdout CLI (satu baris JSON). `tempPassword` hanya bila akun owner baru dibuat. */
export const ProvisionTenantResultSchema = z.object({
  ok: z.boolean(),
  code: ProvisionRejectCodeSchema.optional(),
  tenantId: z.uuid(),
  ownerUserId: z.uuid(),
  accountCreated: z.boolean(),
  tempPassword: z.string().min(16).optional(),
});

export const TENANT_PROVISIONED = { type: 'TenantProvisioned', version: 1 } as const;

/** Payload outbox `TenantProvisioned` v1. */
export const TenantProvisionedV1Schema = z.object({
  tenantId: z.uuid(),
  code: z.string(),
  name: z.string(),
  ownerUserId: z.uuid(),
  provisionedAt: TimestampSchema,
});

// CORE_IAM-008. Reset kata sandi oleh operator: `account:reset-password --tenant-code KOPC --email … --note … [--multi-tenant-ack]`.
// Fungsi `platform.account_reset_password` (ADR-002) adalah validator berwenang; argumen tidak sah → exit 2 tanpa audit.
export const ResetPasswordArgsSchema = z.strictObject({
  tenantCode: z.string().trim().toUpperCase().regex(TENANT_CODE_PATTERN),
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  note: singleLineText(200),
  multiTenantAck: z.boolean().default(false),
});

/** Panjang minimum sandi sementara (dinaikkan ke `auth.password_min_length` bila lebih besar). */
export const RESET_TEMP_PASSWORD_MIN_LENGTH = 20;

/** Keluaran stdout CLI (satu baris JSON). `tempPassword` dicetak sekali, tidak pernah ke log/audit. */
export const ResetPasswordResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), tempPassword: z.string().min(RESET_TEMP_PASSWORD_MIN_LENGTH) }),
  z.object({
    ok: z.literal(false),
    code: z.enum(['NOT_FOUND', 'MULTI_TENANT_ACCOUNT', 'RATE_LIMITED']),
    otherTenantCount: z.int().positive().optional(),
  }),
]);

export type ProvisionTenantArgs = z.output<typeof ProvisionTenantArgsSchema>;
export type ProvisionTenantInput = z.output<typeof ProvisionTenantInputSchema>;
export type ProvisionRejectCode = z.output<typeof ProvisionRejectCodeSchema>;
export type ProvisionTenantResult = z.output<typeof ProvisionTenantResultSchema>;
export type TenantProvisionedV1 = z.output<typeof TenantProvisionedV1Schema>;
export type ResetPasswordArgs = z.output<typeof ResetPasswordArgsSchema>;
export type ResetPasswordResult = z.output<typeof ResetPasswordResultSchema>;
