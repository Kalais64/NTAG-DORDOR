import { z } from 'zod';

// CORE_IAM-006: ganti kata sandi (mode wajib dengan `changeTicket`, mode sukarela dengan Bearer backoffice) + kebijakan.
// Satu fungsi murni `checkPassword` dipakai FE (petunjuk langsung) dan BE (penegakan). NIST SP 800-63B-4 §3.1.1.2:
// NFC (bukan NFKC), panjang per code point, tanpa aturan komposisi/kedaluwarsa, dibandingkan utuh dengan daftar.
// Hanya mengimpor zod: `common/http.ts` memakai skema `details` dari sini (tanpa siklus impor).

/** Tiket/JWT bertanda tangan server (= `SignedTokenSchema`), opaque bagi FE. */
const SignedTokenSchema = z.jwt();

export const PASSWORD_MAX_LENGTH = 128;
/** Batas bawah setelan `auth.password_min_length` (default 15, rentang 15–64, ERD §5). */
export const PASSWORD_MIN_LENGTH_DEFAULT = 15;

export const PasswordRejectReasonSchema = z.enum([
  'too_short',
  'too_long',
  'common',
  'contains_identity',
  'same_as_current',
]);
export type PasswordRejectReason = z.output<typeof PasswordRejectReasonSchema>;

/** Panjang dalam code point setelah NFC (`é` tersusun = terurai = 1). */
export const passwordLength = (pw: string): number => Array.from(pw.normalize('NFC')).length;

/** Sandi di body: 1–128 code point setelah NFC (129 → 400 `VALIDATION`, sebelum kebijakan). */
const PasswordInput = z
  .string()
  .min(1)
  .refine((s) => passwordLength(s) <= PASSWORD_MAX_LENGTH, {
    error: `maksimal ${String(PASSWORD_MAX_LENGTH)} karakter`,
  });

/**
 * `POST /auth/password/change`. Mode wajib (tanpa Authorization): `changeTicket` dari 403 `PASSWORD_CHANGE_REQUIRED`;
 * `currentPassword` = sandi sementara yang baru diketik di layar login dan wajib cocok dengan
 * hash tersimpan; salah → 401 `UNAUTHENTICATED`, tiket hangus tanpa pengganti (login ulang).
 * Mode sukarela: `Authorization: Bearer <access backoffice>` + `{currentPassword, newPassword}`.
 * 200 = `BackofficeLoginResponseSchema` (mode sukarela selalu `next: 'session'`, tenant sama); 401 `UNAUTHENTICATED`
 * (tiket tidak sah/terpakai/kedaluwarsa, sesi usang) atau `LOGIN_FAILED` (mode sukarela: `currentPassword` salah,
 * tanpa `details`); 422 `PASSWORD_POLICY` (`details.changeTicket` = tiket pengganti pada mode wajib, tiket lama hangus).
 */
export const PasswordChangeRequestSchema = z.strictObject({
  /** Ada = mode wajib; tidak ada = mode sukarela (wajib Bearer backoffice). */
  changeTicket: SignedTokenSchema.optional(),
  currentPassword: PasswordInput,
  newPassword: PasswordInput,
});
export type PasswordChangeRequest = z.output<typeof PasswordChangeRequestSchema>;

/** `GET /auth/password-policy` (publik): panjang minimum dari setelan platform; FE memakainya untuk `checkPassword`. */
export const PasswordPolicyResponseSchema = z.object({
  minLength: z.int().min(PASSWORD_MIN_LENGTH_DEFAULT).max(64),
  maxLength: z.literal(PASSWORD_MAX_LENGTH),
});
export type PasswordPolicyResponse = z.output<typeof PasswordPolicyResponseSchema>;

/** `details` 422 `PASSWORD_POLICY`. */
export const PasswordPolicyDetailsSchema = z.object({
  reasons: z.array(PasswordRejectReasonSchema).min(1),
  changeTicket: SignedTokenSchema.optional(),
});

export interface PasswordCheckOptions {
  minLength: number;
  /** Kata konteks: bagian lokal email, nama brand keanggotaan; `seduhin` selalu ditambahkan. */
  identity: readonly string[];
  current?: string;
  /** Daftar sandi umum (`loadCommonPasswords()`); set kosong = hanya cek pola struktural. */
  common: ReadonlySet<string>;
}
export interface PasswordCheckResult {
  ok: boolean;
  reasons: PasswordRejectReason[];
}

const fold = (s: string) => s.normalize('NFC').toLowerCase();
const letters = (s: string) => fold(s).replace(/[^\p{L}]/gu, '');

/** Seluruh string = satu unit diulang (ekor boleh terpotong), unit ≤ setengah panjang: `aaaa…`, `abcabc…`, `passwordpassword`. */
function isRepetition(cp: readonly string[]): boolean {
  for (let p = 1; p <= cp.length / 2; p++) {
    if (cp.every((c, i) => i < p || c === cp[i - p])) return true;
  }
  return false;
}

/** Jalan angka/keyboard/abjad (maju atau mundur, berputar): `123456789012345`, `qwertyuiopasdfgh`, `1q2w3e4r5t6y7u8i`. */
const WALKS = [
  '1234567890',
  'qwertyuiopasdfghjklzxcvbnm',
  '1q2w3e4r5t6y7u8i9o0p',
  '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p',
  'qazwsxedcrfvtgbyhnujmikolp',
  'abcdefghijklmnopqrstuvwxyz',
].flatMap((w) => [w, Array.from(w).reverse().join('')]);
function isWalk(s: string): boolean {
  return WALKS.some((w) => w.repeat(Math.ceil(s.length / w.length) + 1).includes(s));
}

/** Kata konteks utuh, boleh diulang dan diselipi angka/tanda baca/spasi: `kopcentral123456`, `seduhinseduhin1`. */
function isIdentity(pw: string, identity: readonly string[]): boolean {
  const core = letters(pw);
  if (core.length === 0) return false;
  return [...identity, 'seduhin'].some((id) => {
    const w = letters(id);
    return (
      w.length > 0 && core.length % w.length === 0 && w.repeat(core.length / w.length) === core
    );
  });
}

/** Kebijakan kata sandi CORE_IAM-006 (fungsi murni, FE & BE). `reasons` terurut tetap; kosong = lolos. */
export function checkPassword(pw: string, opts: PasswordCheckOptions): PasswordCheckResult {
  // Panjang dihitung dari bentuk NFC sebelum `.toLowerCase()` (QA-I006-01: `U+0130` mengembang saat lowercase).
  const len = passwordLength(pw);
  const lower = fold(pw);
  const reasons: PasswordRejectReason[] = [];
  if (len < opts.minLength) reasons.push('too_short');
  if (len > PASSWORD_MAX_LENGTH) reasons.push('too_long');
  if (opts.common.has(lower) || isRepetition(Array.from(lower)) || isWalk(lower))
    reasons.push('common');
  if (isIdentity(pw, opts.identity)) reasons.push('contains_identity');
  if (opts.current !== undefined && fold(opts.current) === lower) reasons.push('same_as_current');
  return { ok: reasons.length === 0, reasons };
}

let common: Promise<ReadonlySet<string>> | undefined;
/** Muat daftar sandi umum sekali (import dinamis: FE memecahnya ke chunk terpisah). */
export function loadCommonPasswords(): Promise<ReadonlySet<string>> {
  common ??= import('./common-passwords.js').then((m) => new Set(m.COMMON_PASSWORDS));
  return common;
}
