import { z } from 'zod';

import { AMOUNT_OUT_OF_RANGE, RupiahCodec } from '../common/rupiah.js';
import type { Rupiah } from '../common/rupiah.js';

// CORE_SHIFT-002 · Bearer backoffice. Batas = Katalog setelan ERD §5 (satu sumber). CHECK DB `outlet_shift_settings_ck`
// hanya menjaga ≥0 dan menit 0–360; batas atas Rupiah ditegakkan skema ini.

/** Batas atas kas awal default, toleransi selisih, dan batas kas keluar: Rp100.000.000. */
export const SHIFT_SETTING_RUPIAH_MAX: Rupiah = 100_000_000n;
/** Batas atas jeda tutup hari otomatis (menit). */
export const DAY_AUTO_CLOSE_DELAY_MAX_MINUTES = 360;

const SettingRupiah = RupiahCodec.refine((v) => v <= SHIFT_SETTING_RUPIAH_MAX, {
  error: AMOUNT_OUT_OF_RANGE,
});

/** Setelan shift & kas per outlet (`shift.outlet_shift_settings`). Rupiah = bigint di domain, integer di JSON. */
export const OutletShiftSettingsSchema = z.strictObject({
  /** Kas awal yang diisikan ke shift yang dibuka berikutnya (BR-03-3). */
  defaultOpeningFloat: SettingRupiah,
  /** Toleransi selisih kas saat tutup shift (BR-03-6). */
  cashVarianceTolerance: SettingRupiah,
  /** Batas kas keluar tanpa persetujuan (BR-03-7). */
  cashOutApprovalLimit: SettingRupiah,
  /** Hitung buta saat tutup shift (BR-03-5). */
  blindClose: z.boolean(),
  /** Jeda tutup hari otomatis, 0–360 menit (BR-09-2). */
  dayAutoCloseDelayMinutes: z.int().min(0).max(DAY_AUTO_CLOSE_DELAY_MAX_MINUTES),
});
export type OutletShiftSettings = z.output<typeof OutletShiftSettingsSchema>;

/** Default outlet baru (ERD §5; handler `OutletCreated` CORE_POS-004 dan seed E1). Dibekukan. */
export const DEFAULT_SHIFT_SETTINGS: Readonly<OutletShiftSettings> = Object.freeze({
  defaultOpeningFloat: 0n,
  cashVarianceTolerance: 10_000n,
  cashOutApprovalLimit: 100_000n,
  blindClose: true,
  dayAutoCloseDelayMinutes: 60,
});

/** `PUT /outlets/{outletId}/shift-settings` (izin `shift.settings.manage`): seluruh setelan, strict. */
export const UpdateShiftSettingsRequestSchema = OutletShiftSettingsSchema;
export type UpdateShiftSettingsRequest = z.output<typeof UpdateShiftSettingsRequestSchema>;

/** `GET /outlets/{outletId}/shift-settings` (izin `iam.outlet.settings.view`); `canEdit` = `shift.settings.manage`. */
export const ShiftSettingsResponseSchema = z.object({
  settings: OutletShiftSettingsSchema,
  canEdit: z.boolean(),
});
export type ShiftSettingsResponse = z.output<typeof ShiftSettingsResponseSchema>;

/** Respons 200 `PUT`: setelan tersimpan (isi sama = tanpa perubahan, tetap 200). */
export const UpdateShiftSettingsResponseSchema = z.object({ settings: OutletShiftSettingsSchema });
export type UpdateShiftSettingsResponse = z.output<typeof UpdateShiftSettingsResponseSchema>;
