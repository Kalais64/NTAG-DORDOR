/**
 * Potongan teks masukan pengguna yang aman dipantulkan di pesan galat (QA-CAT002-01): membuang karakter
 * kontrol C0/C1/DEL (Cc), format/bidi/BOM/ZWSP (Cf), pemisah baris/paragraf U+2028/2029 (Zl/Zp), dan
 * surrogate tunggal (Cs), lalu memotong ≤`max` code point (ditambah '…' bila terpotong). Berhenti membaca
 * begitu batas terlampaui, jadi masukan 1 MiB tidak disalin utuh.
 */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;

export const ECHO_MAX_CHARS = 40;

export function echoSafe(input: string, max: number = ECHO_MAX_CHARS): string {
  let out = '';
  let kept = 0;
  for (const ch of input) {
    if (UNSAFE.test(ch)) continue;
    if (kept === max) return `${out}…`;
    out += ch;
    kept += 1;
  }
  return out;
}
