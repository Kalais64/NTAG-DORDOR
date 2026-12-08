import { z } from 'zod';

import { TENANT_CODE_PATTERN } from '../platform/index.js';

// CORE_IAM-004. Buat outlet (BP-01.S2): Fase 1 lewat CLI operator `outlet:create --tenant-code …`; skema isi dipakai
// ulang form Owner pasca-pilot. Aturan dicerminkan CHECK DB `iam.outlet` (kode, jam tutup hari).

/** Zona waktu outlet (ERD `iam.outlet.timezone`): WIB/WITA/WIT. */
export const OutletTimezoneSchema = z.enum(['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura']);

export const OUTLET_CODE_PATTERN = /^[A-Z]{2,6}$/;
/** Jam tutup hari usaha `HH:MM` lokal, 00:00–12:00 (ERD §5; CHECK `outlet_day_cutoff_ck`). */
export const DayCutoffSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .refine((v) => v <= '12:00', { error: 'jam tutup hari 00:00–12:00' });

/** Isi outlet baru. `code` dinormalkan huruf besar; tanpa kunci tenant/outlet (tenant dari konteks server). */
export const CreateOutletInputSchema = z.strictObject({
  code: z.string().trim().toUpperCase().regex(OUTLET_CODE_PATTERN),
  name: z.string().trim().min(1).max(80),
  timezone: OutletTimezoneSchema.default('Asia/Jakarta'),
  dayCutoff: DayCutoffSchema.default('04:00'),
  npwpd: z.string().trim().min(1).max(30).optional(),
  receiptHeader: z.string().max(300).optional(),
  receiptFooter: z.string().max(300).optional(),
});

/** Argumen CLI operator (ADR-002 Adendum 2): kode tenant di-resolve server, `note` wajib. */
export const CreateOutletArgsSchema = CreateOutletInputSchema.extend({
  tenantCode: z.string().trim().toUpperCase().regex(TENANT_CODE_PATTERN),
  note: z.string().trim().min(1).max(200),
});

export const CreateOutletRejectCodeSchema = z.enum([
  'OUTLET_QUOTA_EXCEEDED',
  'OUTLET_CODE_TAKEN',
  'TENANT_INACTIVE',
  'NOT_FOUND',
  'RATE_LIMITED',
]);

/** Keluaran stdout CLI (satu baris JSON). Berhasil: `code` = kode outlet; ditolak: `code` = kode penolakan. */
export const CreateOutletResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    outletId: z.uuid(),
    code: z.string().regex(OUTLET_CODE_PATTERN),
    status: z.literal('setup'),
  }),
  z.object({ ok: z.literal(false), code: CreateOutletRejectCodeSchema }),
]);

export const OUTLET_CREATED = { type: 'OutletCreated', version: 1 } as const;

/** Payload outbox `OutletCreated` v1 (pendengar: setelan bawaan outlet, CORE_POS-004). */
export const OutletCreatedV1Schema = z.object({
  outletId: z.uuid(),
  code: z.string().regex(OUTLET_CODE_PATTERN),
  name: z.string().min(1),
  timezone: OutletTimezoneSchema,
  dayCutoff: DayCutoffSchema,
});

export type CreateOutletInput = z.output<typeof CreateOutletInputSchema>;
export type CreateOutletArgs = z.output<typeof CreateOutletArgsSchema>;
export type CreateOutletRejectCode = z.output<typeof CreateOutletRejectCodeSchema>;
export type CreateOutletResult = z.output<typeof CreateOutletResultSchema>;
export type OutletCreatedV1 = z.output<typeof OutletCreatedV1Schema>;
