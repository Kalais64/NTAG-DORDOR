import { z } from 'zod';

/** Karakter kontrol C0 (0x00–0x1F), DEL (0x7F), C1 (0x80–0x9F), serta pemisah baris LS/PS (U+2028/U+2029). */
const SINGLE_LINE_CONTROL = /[\p{Cc}\u2028\u2029]/u;

/** Teks satu baris (tanpa karakter kontrol/baris baru), di-trim, `min`–`max` karakter (bawaan `min = 1`). */
export const singleLineText = (max: number, min = 1) =>
  z
    .string()
    .refine((v) => !SINGLE_LINE_CONTROL.test(v), {
      error: 'tidak boleh memuat karakter kontrol atau baris baru',
    })
    .trim()
    .min(min)
    .max(max);
