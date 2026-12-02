import { z } from 'zod';

/** Uang dalam rupiah utuh. Tidak pernah `number`/float. */
export type Rupiah = bigint;

/** Batas atas = kolom Postgres `bigint`. */
export const RUPIAH_MAX: Rupiah = 9_223_372_036_854_775_807n;

export const RUPIAH_INVALID = 'RUPIAH_INVALID';

/** Rupiah ≥ 0 bertipe bigint (angka JS ditolak agar tidak ada float yang lolos). */
export const RupiahSchema = z
  .bigint({ error: RUPIAH_INVALID })
  .min(0n, { error: RUPIAH_INVALID })
  .max(RUPIAH_MAX, { error: RUPIAH_INVALID });
