import { randomInt } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Kode buatan server untuk baris tanpa kunci (format CORE_CATALOG-002: huruf awalan + 6 karakter base32, diawali huruf
 * agar tidak diubah spreadsheet menjadi angka): `V` sku varian, `G` kode grup, `O` kode opsi. Dibuat ulang bila bentrok
 * dengan kode di `taken` (yang sekaligus diisi kode baru).
 */
export function serverCode(prefix: 'V' | 'G' | 'O', taken: Set<string>): string {
  let code: string;
  do code = prefix + Array.from({ length: 6 }, () => BASE32.charAt(randomInt(32))).join('');
  while (taken.has(code));
  taken.add(code);
  return code;
}
