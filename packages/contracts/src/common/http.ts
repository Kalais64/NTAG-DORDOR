import { z } from 'zod';

import { CSV_MAX_ERRORS, CsvRowErrorSchema } from '../catalog/csv.js';
import { MODIFIER_MAX_ISSUES, ModifierIssueSchema } from '../catalog/modifier-selection.js';
import { PasswordPolicyDetailsSchema } from '../iam/password.js';
import { PaymentMethodKindSchema } from '../pos/payment-method.js';
import { RupiahCodec } from './rupiah.js';

/**
 * Prefix semua endpoint API: FE memanggil `/api/<path>` (dev: Vite mem-proxy `/api` ke API). Path di story/kontrak
 * ditulis tanpa prefix (`POST /auth/pin` = `POST /api/auth/pin`). `GET /health` berada di luar prefix.
 */
export const API_PREFIX = '/api';

/** UUIDv7 dibuat klien: kunci idempotensi dan ID shift (PLATFORM-003, CORE_SHIFT-001). */
export const UuidV7Schema = z.uuid({ version: 'v7' });
export const IdempotencyKeySchema = UuidV7Schema;
/**
 * ID entitas dari input (path/body) dinormalisasi huruf kecil (QA-I002-01): `z.uuid()` dan Postgres menerima huruf
 * besar, sedangkan pembanding identitas (mis. diri sendiri) dan `audit_log.entity_id` (teks) peka huruf.
 */
export const EntityIdSchema = z.uuid().toLowerCase();
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
/** Header respons bernilai `true` bila respons adalah replay dari rekaman idempotensi. */
export const IDEMPOTENT_REPLAYED_HEADER = 'Idempotent-Replayed';

/** Tanggal usaha lokal outlet `YYYY-MM-DD`; waktu = ISO 8601 (server mengirim UTC `Z`). */
export const BusinessDateSchema = z.iso.date();
export const TimestampSchema = z.iso.datetime({ offset: true });

/** Kode galat bernama + status HTTP-nya. Satu-satunya daftar kode galat API E1. */
export const ERROR_STATUS = {
  VALIDATION: 400,
  /** CORE_CATALOG-002: header CSV kurang/asing/ganda atau encoding/sintaks header tidak sah. */
  CSV_HEADER_INVALID: 400,
  IDEMPOTENCY_KEY_INVALID: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  /**
   * Login backoffice gagal (CORE_IAM-005): email tak dikenal, sandi salah, akun terkunci, atau nonaktif → satu kode, pesan
   * `BACKOFFICE_LOGIN_FAILED_MESSAGE`, tanpa `details` (respons seragam, ADR-002 Adendum 3 butir 8). Bukan 423.
   */
  LOGIN_FAILED: 401,
  DEVICE_REVOKED: 401,
  DEVICE_INVALID: 401,
  FORBIDDEN: 403,
  /** Modul opsional nonaktif di outlet token (PLATFORM-009, `@RequiresModule`). */
  MODULE_INACTIVE: 403,
  USER_NOT_IN_OUTLET: 403,
  /**
   * Peran target tidak di bawah pelaku (CORE_IAM-002/007): Owner hanya dikelola Owner; peran sistem wajib berpangkat
   * < pelaku (Owner 3, Manager 2, lainnya 1); peran kustom → izin target ⊆ izin pelaku. Tanpa details.
   * UI: "Peran staf ini setara atau di atas peran Anda".
   */
  ROLE_HIERARCHY: 403,
  /** Kelola staf (CORE_IAM-007): peran/outlet/status diri sendiri tidak boleh diubah. */
  SELF_CHANGE_FORBIDDEN: 403,
  /** Login backoffice (CORE_IAM-005): sandi sementara wajib diganti; `details.changeTicket` untuk CORE_IAM-006. */
  PASSWORD_CHANGE_REQUIRED: 403,
  /** Login backoffice: akun tanpa keanggotaan aktif di tenant mana pun. */
  NO_ACTIVE_MEMBERSHIP: 403,
  /** `POST /auth/select-tenant`: `tenantId` bukan keanggotaan aktif akun tiket. */
  NOT_A_MEMBER: 403,
  NOT_FOUND: 404,
  SHIFT_ALREADY_OPEN: 409,
  BUSINESS_DAY_CLOSED: 409,
  /** @deprecated Tidak lagi dikirim API (QA-E1-02); ganti `ID_UNAVAILABLE`. Dihapus setelah FE berpindah. */
  ID_CONFLICT: 409,
  /**
   * ID buatan klien (UUIDv7) tidak dapat dipakai: satu kode + pesan generik untuk semua sebab (dipakai perangkat lain,
   * dipakai di tempat yang tidak terlihat pemanggil), tanpa `details`. Klien membuat ID baru lalu mengirim ulang.
   */
  ID_UNAVAILABLE: 409,
  NO_OPEN_SHIFT: 409,
  /**
   * Setelan bawaan outlet belum dibuat (handler `OutletCreated` belum jalan, CORE_POS-004): order/bayar tanpa
   * setelan pajak atau metode `cash`, buka shift / shift kini tanpa setelan shift. UI: "Outlet belum siap, hubungi Owner".
   */
  OUTLET_NOT_READY: 409,
  IDEMPOTENCY_IN_PROGRESS: 409,
  /** Zona waktu outlet hanya bisa diubah selama outlet `setup` (CORE_IAM-009; nomor nota & tanggal usaha bergantung). */
  OUTLET_NOT_IN_SETUP: 409,
  /**
   * Jam tutup hari baru berlaku < 3 hari lalu (jendela sinkron offline, CORE_IAM-009); `details.availableFrom` = tanggal
   * usaha pertama perubahan berikutnya boleh diajukan.
   */
  DAY_CUTOFF_RECENTLY_CHANGED: 409,
  /**
   * Kunci optimistik (CORE_POS-005): `version` request ≠ versi tersimpan. `details.current` = isi + versi kini
   * (bentuk per sumber daya, mis. `TaxSettingsConflictSchema`). UI: "Setelan diubah orang lain, muat ulang".
   */
  VERSION_CONFLICT: 409,
  /**
   * CORE_POS-007: `expectedTotal` (pratinjau klien) ≠ total yang ditagih server (harga katalog/setelan pajak berubah).
   * Tanpa tulisan & tanpa rekaman idempotensi; klien refetch `GET /pos/catalog`, konfirmasi ulang, `Idempotency-Key` baru.
   */
  PRICE_CHANGED: 409,
  /** CORE_IAM-007 BR-01-5: menurunkan/menonaktifkan Owner aktif terakhir tenant. */
  LAST_OWNER: 409,
  /** CORE_IAM-007: nama tampilan sudah dipakai staf aktif lain (tanpa beda huruf besar/kecil). */
  NAME_TAKEN: 409,
  /** CORE_CATALOG-002: berkas CSV melebihi batas 1 MB atau >2.000 baris data. */
  CSV_TOO_LARGE: 413,
  VARIANT_NOT_FOUND: 422,
  INSUFFICIENT_TENDER: 422,
  PAYMENT_METHOD_INACTIVE: 422,
  /** Tunai tidak bisa dinonaktifkan: jalur bayar offline (CORE_POS-006, ADR-003). */
  CASH_ALWAYS_ACTIVE: 422,
  /** Field tidak berlaku untuk sumber daya ini (CORE_POS-006: `requiresReference` pada metode `cash`). */
  NOT_APPLICABLE: 422,
  IDEMPOTENCY_KEY_REUSED: 422,
  /** CORE_IAM-007: PIN digit sama semua atau berurutan naik/turun. */
  PIN_WEAK: 422,
  /** CORE_IAM-007: outlet penugasan tidak ada di tenant. */
  OUTLET_NOT_FOUND: 422,
  /**
   * Kata sandi baru ditolak kebijakan (CORE_IAM-006): `details.reasons`; mode wajib juga `details.changeTicket` (tiket
   * pengganti, batas 5 mnt sejak login tidak diperpanjang). UI memetakan tiap alasan ke teks Bahasa Indonesia.
   */
  PASSWORD_POLICY: 422,
  /** CORE_CATALOG-002: validasi baris impor CSV gagal; `details.errors` (≤100) per baris & kolom. */
  CSV_INVALID: 422,
  /**
   * CORE_CATALOG-004: pilihan modifier baris order tidak sah; `details.issues` (≤100) per baris & grup agar UI
   * menandai grup yang perlu diperbaiki. Opsi arsip/produk lain/tenant lain = satu alasan `OPTION_UNAVAILABLE`.
   */
  MODIFIER_SELECTION_INVALID: 422,
  PIN_LOCKED: 423,
  /** PIN staf diblokir setelah gagal beruntun (CORE_IAM-002); hanya dibuka pemegang `iam.pin.unlock` atau reset PIN. */
  PIN_BLOCKED: 423,
  /** Login PIN di perangkat ini ditunda (throttle perangkat, CORE_IAM-002); respons membawa `Retry-After` (detik). */
  RATE_LIMITED: 429,
  INTERNAL: 500,
  /** Batas stream SSE outlet/proses tercapai (PLATFORM-008); respons membawa `Retry-After` (detik). */
  STREAM_LIMIT: 503,
} as const;

export type ApiErrorCode = keyof typeof ERROR_STATUS;
export const ERROR_CODES = Object.keys(ERROR_STATUS) as [ApiErrorCode, ...ApiErrorCode[]];
export const ErrorCodeSchema = z.enum(ERROR_CODES);

const err = <C extends ApiErrorCode, D extends z.ZodType>(code: C, details: D) =>
  z.object({ code: z.literal(code), message: z.string(), details });

const DETAIL_CODES = [
  'VALIDATION',
  'INVALID_CREDENTIALS',
  'PIN_LOCKED',
  'RATE_LIMITED',
  'PASSWORD_CHANGE_REQUIRED',
  'SHIFT_ALREADY_OPEN',
  'DAY_CUTOFF_RECENTLY_CHANGED',
  'VARIANT_NOT_FOUND',
  'INSUFFICIENT_TENDER',
  'PAYMENT_METHOD_INACTIVE',
  'VERSION_CONFLICT',
  'PRICE_CHANGED',
  'PASSWORD_POLICY',
  'CSV_INVALID',
  'MODIFIER_SELECTION_INVALID',
] as const satisfies readonly ApiErrorCode[];
type PlainCode = Exclude<ApiErrorCode, (typeof DETAIL_CODES)[number]>;
const PLAIN_CODES = ERROR_CODES.filter(
  (c): c is PlainCode => !(DETAIL_CODES as readonly string[]).includes(c),
) as [PlainCode, ...PlainCode[]];

/**
 * Bentuk galat tunggal `{ code, message, details? }` untuk semua endpoint. `message` untuk log/dev,
 * UI memetakan teks dari `code`. `details` hanya ada pada kode yang membawanya.
 */
export const ApiErrorSchema = z.discriminatedUnion('code', [
  err(
    'VALIDATION',
    z.object({ issues: z.array(z.object({ path: z.string(), message: z.string() })) }),
  ),
  err('INVALID_CREDENTIALS', z.object({ attemptsLeft: z.int().min(0) })),
  err('PIN_LOCKED', z.object({ lockedUntil: TimestampSchema })),
  err('RATE_LIMITED', z.object({ retryAt: TimestampSchema })),
  err('PASSWORD_CHANGE_REQUIRED', z.object({ changeTicket: z.jwt() })),
  err('SHIFT_ALREADY_OPEN', z.object({ shiftId: z.uuid() })),
  err('DAY_CUTOFF_RECENTLY_CHANGED', z.object({ availableFrom: BusinessDateSchema })),
  err('VARIANT_NOT_FOUND', z.object({ variantIds: z.array(z.uuid()).min(1) })),
  /** `payable` = total yang ditagih setelah pembulatan tunai (CORE_POS-002); UI menampilkan kekurangannya. */
  err('INSUFFICIENT_TENDER', z.object({ payable: RupiahCodec })),
  /** Outlet tidak punya metode bayar aktif berjenis `kind` (mis. Tunai dinonaktifkan pemilik). */
  err('PAYMENT_METHOD_INACTIVE', z.object({ kind: PaymentMethodKindSchema })),
  err('VERSION_CONFLICT', z.object({ current: z.looseObject({ version: z.int().positive() }) })),
  /** `payable` = total server (setelah pembulatan tunai); versi katalog & pajak yang dipakai menghitungnya. */
  err(
    'PRICE_CHANGED',
    z.object({
      payable: RupiahCodec,
      catalogVersion: z.int().positive(),
      taxSettingsVersion: z.int().positive(),
    }),
  ),
  err('PASSWORD_POLICY', PasswordPolicyDetailsSchema),
  err('CSV_INVALID', z.object({ errors: z.array(CsvRowErrorSchema).min(1).max(CSV_MAX_ERRORS) })),
  err(
    'MODIFIER_SELECTION_INVALID',
    z.object({ issues: z.array(ModifierIssueSchema).min(1).max(MODIFIER_MAX_ISSUES) }),
  ),
  z.object({ code: z.enum(PLAIN_CODES), message: z.string() }),
]);

export type ApiError = z.output<typeof ApiErrorSchema>;
