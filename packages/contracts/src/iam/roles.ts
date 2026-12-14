import { z } from 'zod';

import { singleLineText } from '../common/text.js';
import { TENANT_CODE_PATTERN } from '../platform/index.js';
import { PermissionCodeSchema } from './permission.js';

// CORE_IAM-002: CLI operator `roles:sync --tenant-code <KODE> --note <catatan>` (ADR-002 Adendum 2) menerapkan izin
// bawaan registry yang belum pernah diterapkan ke peran sistem tenant yang sudah ada. Idempoten.

export const SystemRoleCodeSchema = z.enum(['owner', 'manager', 'kasir', 'barista', 'pelayan']);

export const SyncRolesArgsSchema = z.strictObject({
  tenantCode: z.string().trim().toUpperCase().regex(TENANT_CODE_PATTERN),
  note: singleLineText(200),
});

/** Pasangan (peran, izin) yang baru ditambahkan; kosong = sudah sinkron (tanpa audit). */
export const RoleGrantSchema = z.object({
  role: SystemRoleCodeSchema,
  permission: PermissionCodeSchema,
});

/** Keluaran stdout CLI (satu baris JSON). */
export const SyncRolesResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), added: z.array(RoleGrantSchema) }),
  z.object({ ok: z.literal(false), code: z.enum(['NOT_FOUND', 'RATE_LIMITED']) }),
]);

export type SystemRoleCode = z.output<typeof SystemRoleCodeSchema>;
export type SyncRolesArgs = z.output<typeof SyncRolesArgsSchema>;
export type RoleGrant = z.output<typeof RoleGrantSchema>;
export type SyncRolesResult = z.output<typeof SyncRolesResultSchema>;
