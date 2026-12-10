import { z } from 'zod';

import { BusinessDateSchema, TimestampSchema, UuidV7Schema } from '../common/http.js';
import { RupiahCodec } from '../common/rupiah.js';

export * from './settings.js';

// CORE_SHIFT-001 (Bearer PIN). Hari usaha (`businessDate`) dan `openedAt` selalu ditentukan server.

export const ShiftSchema = z.object({
  id: z.uuid(),
  outletId: z.uuid(),
  deviceId: z.uuid(),
  businessDate: BusinessDateSchema,
  openingFloat: RupiahCodec,
  openedBy: z.uuid(),
  openedAt: TimestampSchema,
  openedOffline: z.boolean(),
  status: z.enum(['open', 'closed']),
});

/** `GET /shifts/current`: shift `open` perangkat ini (atau null) + kas awal default outlet. */
export const CurrentShiftResponseSchema = z.object({
  shift: ShiftSchema.nullable(),
  defaultOpeningFloat: RupiahCodec,
});

/**
 * `POST /shifts/open` (izin `shift.open`) → 201 baru / 200 kirim ulang `id` yang sama (data asli).
 * `id` = UUIDv7 dari klien; `openingFloat` kosong = default outlet.
 */
export const OpenShiftRequestSchema = z.strictObject({
  id: UuidV7Schema,
  openingFloat: RupiahCodec.optional(),
});

export type Shift = z.output<typeof ShiftSchema>;
export type CurrentShiftResponse = z.output<typeof CurrentShiftResponseSchema>;
export type OpenShiftRequest = z.output<typeof OpenShiftRequestSchema>;

/** Event outbox `ShiftOpened` v1 (ADR-001 §9: skema Zod per versi). Payload jsonb = bentuk wire (Rupiah angka). */
export const SHIFT_OPENED = { type: 'ShiftOpened', version: 1 } as const;
export const ShiftOpenedV1Schema = z.object({
  shiftId: z.uuid(),
  outletId: z.uuid(),
  deviceId: z.uuid(),
  businessDayId: z.uuid(),
  businessDate: BusinessDateSchema,
  openingFloat: RupiahCodec,
  openedBy: z.uuid(),
  openedAt: TimestampSchema,
});
export type ShiftOpenedV1 = z.output<typeof ShiftOpenedV1Schema>;
