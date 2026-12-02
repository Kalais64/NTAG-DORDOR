import { z } from 'zod';

/** Uang dalam rupiah utuh. Tidak pernah `number`/float. Satu-satunya definisi batas uang (K7). */
export type Rupiah = bigint;

/**
 * Batas per nilai (termasuk total nota): Rp999.999.999.999. Jauh di bawah `Number.MAX_SAFE_INTEGER`
 * sehingga aman bila suatu saat dikonversi ke angka JS, dan di bawah kolom Postgres `bigint`.
 * Varian bertanda dibatasi ±RUPIAH_MAX.
 */
export const RUPIAH_MAX: Rupiah = 999_999_999_999n;

export const RUPIAH_INVALID = 'RUPIAH_INVALID';
export const AMOUNT_OUT_OF_RANGE = 'AMOUNT_OUT_OF_RANGE';

/** Rupiah 0..RUPIAH_MAX bertipe bigint (angka JS ditolak agar tidak ada float yang lolos). */
export const RupiahSchema = z
  .bigint({ error: RUPIAH_INVALID })
  .min(0n, { error: RUPIAH_INVALID })
  .max(RUPIAH_MAX, { error: AMOUNT_OUT_OF_RANGE });

/** Rupiah bertanda −RUPIAH_MAX..RUPIAH_MAX (mis. pembulatan, selisih kas). */
export const SignedRupiahSchema = z
  .bigint({ error: RUPIAH_INVALID })
  .min(-RUPIAH_MAX, { error: AMOUNT_OUT_OF_RANGE })
  .max(RUPIAH_MAX, { error: AMOUNT_OUT_OF_RANGE });

const SafeIntJson = z
  .int({ error: RUPIAH_INVALID })
  .min(Number.MIN_SAFE_INTEGER, { error: AMOUNT_OUT_OF_RANGE })
  .max(Number.MAX_SAFE_INTEGER, { error: AMOUNT_OUT_OF_RANGE });

/**
 * JSON integer (0..MAX_SAFE_INTEGER) ↔ `Rupiah` bigint. Akhiran `Codec` = bentuk JSON ↔ domain; dipakai
 * untuk setiap uang di request/response. Decode menolak > RUPIAH_MAX; encode menolak bigint > RUPIAH_MAX.
 */
export const RupiahCodec = z.codec(SafeIntJson.min(0, { error: RUPIAH_INVALID }), RupiahSchema, {
  decode: (n) => BigInt(n),
  encode: (b) => Number(b),
});

/** JSON integer bertanda ↔ `SignedRupiahSchema` (±RUPIAH_MAX), mis. pembulatan tunai (≤0). */
export const SignedRupiahCodec = z.codec(SafeIntJson, SignedRupiahSchema, {
  decode: (n) => BigInt(n),
  encode: (b) => Number(b),
});

/** Benar bila `value` berada dalam 0..RUPIAH_MAX. */
export function isRupiahInRange(value: Rupiah): boolean {
  return value >= 0n && value <= RUPIAH_MAX;
}
