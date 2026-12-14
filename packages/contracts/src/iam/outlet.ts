import { z } from 'zod';

import { BusinessDateSchema } from '../common/http.js';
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

/** Pemisah baris Unicode: CRLF, CR, LF, NEL (U+0085), LS (U+2028), PS (U+2029). */
export const UNICODE_LINE_BREAK = /\r\n|\r|\n|\u0085|\u2028|\u2029/;

/** Karakter kontrol C0 (0x00–0x1F), DEL (0x7F), C1 (0x80–0x9F), serta pemisah baris LS/PS (U+2028/U+2029). */
const SINGLE_LINE_CONTROL = /[\p{Cc}\u2028\u2029]/u;

/** Kontrol terlarang di teks struk multi-baris: seluruh C0/DEL/C1 kecuali LF (0x0A) dan CR (0x0D). */
function hasForbiddenReceiptControl(v: string): boolean {
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if ((c < 0x20 && c !== 0x0a && c !== 0x0d) || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

/** Hitung jumlah baris teks struk memakai seluruh pemisah baris Unicode (satu sumber validasi API & FE). */
export function countReceiptLines(v: string): number {
  return v.split(UNICODE_LINE_BREAK).length;
}

/** Teks satu baris (tanpa kontrol/baris baru), di-trim, 1–`max` karakter. */
export const singleLineText = (max: number) =>
  z
    .string()
    .refine((v) => !SINGLE_LINE_CONTROL.test(v), {
      error: 'tidak boleh memuat karakter kontrol atau baris baru',
    })
    .trim()
    .min(1)
    .max(max);

/** Teks kepala/kaki struk: muat di struk 58 mm (aturan sistem, bukan setelan). */
export const RECEIPT_TEXT_MAX_CHARS = 300;
export const RECEIPT_TEXT_MAX_LINES = 6;
export const ReceiptTextSchema = z
  .string()
  .max(RECEIPT_TEXT_MAX_CHARS)
  .refine((v) => !hasForbiddenReceiptControl(v), {
    error: 'tidak boleh memuat karakter kontrol',
  })
  .refine((v) => countReceiptLines(v) <= RECEIPT_TEXT_MAX_LINES, {
    error: `maks ${String(RECEIPT_TEXT_MAX_LINES)} baris`,
  });

const OutletName = singleLineText(80);
const NpwpdText = singleLineText(30);
const Npwpd = NpwpdText.nullable();

/** Isi outlet baru. `code` dinormalkan huruf besar; tanpa kunci tenant/outlet (tenant dari konteks server). */
export const CreateOutletInputSchema = z.strictObject({
  code: z.string().trim().toUpperCase().regex(OUTLET_CODE_PATTERN),
  name: OutletName,
  timezone: OutletTimezoneSchema.default('Asia/Jakarta'),
  dayCutoff: DayCutoffSchema.default('04:00'),
  npwpd: NpwpdText.optional(),
  receiptHeader: ReceiptTextSchema.optional(),
  receiptFooter: ReceiptTextSchema.optional(),
});

/** Argumen CLI operator (ADR-002 Adendum 2): kode tenant di-resolve server, `note` wajib. */
export const CreateOutletArgsSchema = CreateOutletInputSchema.extend({
  tenantCode: z.string().trim().toUpperCase().regex(TENANT_CODE_PATTERN),
  note: singleLineText(200),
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

// CORE_IAM-009. Profil outlet & teks struk (BP-01.S3, BR-09-1). Bearer backoffice, `{scope:'outlet'}` (CORE_IAM-010).

/** Status outlet (ERD §4 `iam.outlet.status`). */
export const OutletStatusSchema = z.enum(['setup', 'active', 'temporarily_closed', 'closed']);

/** Profil outlet; `dayCutoff` = jam tutup yang berlaku untuk tanggal usaha sekarang. */
export const OutletProfileSchema = z.object({
  name: OutletName,
  npwpd: Npwpd,
  receiptHeader: ReceiptTextSchema,
  receiptFooter: ReceiptTextSchema,
  timezone: OutletTimezoneSchema,
  dayCutoff: DayCutoffSchema,
  status: OutletStatusSchema,
});

/**
 * `GET /outlets/{outletId}/profile` (izin `iam.outlet.settings.view`) dan respons 200 `PATCH`. `dayCutoffNext` hanya
 * bila perubahan jam tutup belum berlaku (`from` = tanggal usaha pertama dengan jam baru). `canEdit` = `iam.outlet.manage`.
 */
export const OutletProfileResponseSchema = z.object({
  profile: OutletProfileSchema,
  dayCutoffNext: z.object({ value: DayCutoffSchema, from: BusinessDateSchema }).optional(),
  canEdit: z.boolean(),
});

/**
 * `PATCH /outlets/{outletId}/profile` (izin `iam.outlet.manage`), strict, ≥1 field. `timezone` hanya saat outlet `setup`
 * (409 `OUTLET_NOT_IN_SETUP`); `dayCutoff` berlaku hari usaha berikutnya (409 `DAY_CUTOFF_RECENTLY_CHANGED`).
 */
export const UpdateOutletProfileRequestSchema = z
  .strictObject({
    name: OutletName.optional(),
    npwpd: Npwpd.optional(),
    receiptHeader: ReceiptTextSchema.optional(),
    receiptFooter: ReceiptTextSchema.optional(),
    timezone: OutletTimezoneSchema.optional(),
    dayCutoff: DayCutoffSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { error: 'minimal satu field' });

/**
 * Batas atas `auth.offline_pin_window_hours` (ERD §5 Katalog setelan, 1–72 jam, default 24): instan offline tertua yang
 * masih bisa disinkron. Dipakai core-iam untuk menurunkan jeda konsolidasi jam tutup hari (CORE_IAM-009).
 */
export const OFFLINE_PIN_WINDOW_HOURS = { min: 1, default: 24, max: 72 } as const;

export type OutletStatus = z.output<typeof OutletStatusSchema>;
export type OutletProfile = z.output<typeof OutletProfileSchema>;
export type OutletProfileResponse = z.output<typeof OutletProfileResponseSchema>;
export type UpdateOutletProfileRequest = z.output<typeof UpdateOutletProfileRequestSchema>;
export type CreateOutletInput = z.output<typeof CreateOutletInputSchema>;
export type CreateOutletArgs = z.output<typeof CreateOutletArgsSchema>;
export type CreateOutletRejectCode = z.output<typeof CreateOutletRejectCodeSchema>;
export type CreateOutletResult = z.output<typeof CreateOutletResultSchema>;
export type OutletCreatedV1 = z.output<typeof OutletCreatedV1Schema>;
