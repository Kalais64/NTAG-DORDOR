import { z } from 'zod';

import { singleLineText } from '../common/text.js';
import { OUTLET_CODE_PATTERN } from '../iam/outlet.js';
import { TENANT_CODE_PATTERN } from '../platform/index.js';
import { ModuleCodeSchema } from './index.js';

// PLATFORM-010. Aktif/nonaktif modul opsional per outlet lewat CLI operator (ADR-002 Adendum 2): kode tenant di-resolve
// server, tanpa `tenant_id` dari argumen. Penolakan bisnis teraudit (exit 1); argumen salah exit 2 tanpa audit.

const tenantCode = z.string().trim().toUpperCase().regex(TENANT_CODE_PATTERN);
const outletCode = z.string().trim().toUpperCase().regex(OUTLET_CODE_PATTERN);

/** `module:enable|module:disable --tenant-code --outlet-code --module --note`. */
export const ModuleToggleArgsSchema = z.strictObject({
  tenantCode,
  outletCode,
  module: ModuleCodeSchema,
  note: singleLineText(200),
});

/** `module:list --tenant-code [--outlet-code]` (baca saja, tanpa audit selain resolver). */
export const ModuleListArgsSchema = z.strictObject({
  tenantCode,
  outletCode: outletCode.optional(),
});

export const ModuleToggleRejectCodeSchema = z.enum([
  'MODULE_UNAVAILABLE',
  'MODULE_DEPENDENCY_MISSING',
  'MODULE_HAS_DEPENDENTS',
  'OUTLET_CLOSED',
  'OUTLET_NOT_FOUND',
  'NOT_FOUND',
  'RATE_LIMITED',
]);

/**
 * Keluaran stdout CLI (satu baris JSON). `changed=false` = sudah dalam keadaan diminta (diaudit, tanpa event);
 * `outletModuleId` kosong hanya bila menonaktifkan modul yang belum pernah diaktifkan (tidak ada baris).
 */
export const ModuleToggleResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    changed: z.boolean(),
    enabled: z.boolean(),
    outletModuleId: z.uuid().optional(),
  }),
  z.object({ ok: z.literal(false), code: ModuleToggleRejectCodeSchema }),
]);

/** Status modul opsional tersedia per outlet (tanpa `config`: setelan dibaca lewat API outlet). */
export const ModuleListResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    outlets: z.array(
      z.object({
        outletId: z.uuid(),
        code: z.string().regex(OUTLET_CODE_PATTERN),
        modules: z.array(z.object({ code: ModuleCodeSchema, enabled: z.boolean() })),
      }),
    ),
  }),
  z.object({
    ok: z.literal(false),
    code: ModuleToggleRejectCodeSchema.extract(['OUTLET_NOT_FOUND', 'NOT_FOUND', 'RATE_LIMITED']),
  }),
]);

export type ModuleToggleArgs = z.output<typeof ModuleToggleArgsSchema>;
export type ModuleListArgs = z.output<typeof ModuleListArgsSchema>;
export type ModuleToggleRejectCode = z.output<typeof ModuleToggleRejectCodeSchema>;
export type ModuleToggleResult = z.output<typeof ModuleToggleResultSchema>;
export type ModuleListResult = z.output<typeof ModuleListResultSchema>;
