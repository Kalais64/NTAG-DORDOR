// Format uang untuk tampilan. Nilai tetap bigint (Rupiah utuh); tidak pernah lewat float.
const nf = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });

/** `80500n` → `Rp80.500`; negatif memakai tanda minus tipografis: `−Rp350`. */
export function formatRupiah(value: bigint): string {
  return value < 0n ? `−Rp${nf.format(-value)}` : `Rp${nf.format(value)}`;
}

/** Isian kasir (`"100.000"`, `"Rp 50000"`) → bigint; tanpa digit → null. */
export function parseRupiahDigits(text: string): bigint | null {
  const digits = text.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  return digits === '' ? null : BigInt(digits);
}
