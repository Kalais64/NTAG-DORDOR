import { z } from 'zod';

import { EntityIdSchema } from '../common/http.js';
import { singleLineText } from './outlet.js';
import { SystemRoleCodeSchema } from './roles.js';

// CORE_IAM-007: kelola staf backoffice (`/iam/staff*`) · Bearer backoffice · izin `iam.staff.manage`.

/** Batas outlet per penugasan staf (aturan sistem). */
export const STAFF_MAX_OUTLETS = 20;

/** PIN 6 digit (aturan sistem). */
export const StaffPinSchema = z.string().regex(/^\d{6}$/);

/** PIN lemah: digit sama semua (`111111`) atau berurutan naik/turun (`123456`, `654321`) → 422 `PIN_WEAK`. */
export function isWeakPin(pin: string): boolean {
  const step = pin.charCodeAt(1) - pin.charCodeAt(0);
  if (Math.abs(step) > 1) return false;
  for (let i = 2; i < pin.length; i++)
    if (pin.charCodeAt(i) - pin.charCodeAt(i - 1) !== step) return false;
  return true;
}

/** `'all'` = semua outlet tenant (hanya Owner yang boleh memberi), atau 1–20 outlet tenant (unik). */
export const StaffOutletsSchema = z.union([
  z.literal('all'),
  z
    .array(EntityIdSchema)
    .min(1)
    .max(STAFF_MAX_OUTLETS)
    .refine((a) => new Set(a).size === a.length, { error: 'outlet duplikat' }),
]);

/** Nama tampilan 1–40, unik (tanpa beda huruf besar/kecil) di antara staf aktif tenant → 409 `NAME_TAKEN`. */
export const StaffDisplayNameSchema = singleLineText(40);

export const StaffStatusSchema = z.enum(['active', 'disabled']);

/** Status PIN di backoffice: `reset_required` = wajib reset (ADR-003 #11) mengalahkan blokir/kunci. */
export const StaffPinStatusSchema = z.enum(['normal', 'locked', 'blocked', 'reset_required']);

export const StaffSchema = z.object({
  id: z.uuid(),
  displayName: z.string().min(1),
  roleCode: SystemRoleCodeSchema,
  outlets: z.union([z.literal('all'), z.array(z.uuid())]),
  status: StaffStatusSchema,
  hasPin: z.boolean(),
  pinStatus: StaffPinStatusSchema,
  hasAccount: z.boolean(),
});

/** `GET /iam/staff`: hanya staf yang penugasannya beririsan dengan outlet tempat aktor memegang izin; urut nama. */
export const StaffAdminListResponseSchema = z.object({ staff: z.array(StaffSchema) });

/** `POST /iam/staff` → 201 `StaffSchema` · 403 · 409 `NAME_TAKEN` · 422 `PIN_WEAK`/`OUTLET_NOT_FOUND`. */
export const CreateStaffRequestSchema = z.strictObject({
  displayName: StaffDisplayNameSchema,
  roleCode: SystemRoleCodeSchema,
  outlets: StaffOutletsSchema,
  pin: StaffPinSchema.optional(),
});

/**
 * `PATCH /iam/staff/{id}` (≥1 field) → 200 `StaffSchema` · 403 `FORBIDDEN`/`SELF_CHANGE_FORBIDDEN` (peran/outlet/status
 * diri sendiri: jangan kirim field itu) · 404 · 409 `LAST_OWNER`/`NAME_TAKEN` · 422 `OUTLET_NOT_FOUND`.
 */
export const UpdateStaffRequestSchema = z
  .strictObject({
    displayName: StaffDisplayNameSchema.optional(),
    roleCode: SystemRoleCodeSchema.optional(),
    outlets: StaffOutletsSchema.optional(),
    status: StaffStatusSchema.optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { error: 'minimal satu field' });

/** `PUT /iam/staff/{id}/pin` → 204 · 403 · 404 · 422 `PIN_WEAK`. */
export const SetStaffPinRequestSchema = z.strictObject({ pin: StaffPinSchema });

export const StaffParamsSchema = z.strictObject({ id: EntityIdSchema });

export type Staff = z.output<typeof StaffSchema>;
export type StaffOutlets = z.output<typeof StaffOutletsSchema>;
export type StaffPinStatus = z.output<typeof StaffPinStatusSchema>;
export type StaffAdminListResponse = z.output<typeof StaffAdminListResponseSchema>;
export type CreateStaffRequest = z.output<typeof CreateStaffRequestSchema>;
export type UpdateStaffRequest = z.output<typeof UpdateStaffRequestSchema>;
export type SetStaffPinRequest = z.output<typeof SetStaffPinRequestSchema>;
