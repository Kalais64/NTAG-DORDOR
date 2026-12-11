// Isian persen ↔ basis poin (1% = 100 bp) tanpa float: teks diurai sebagai digit, bukan lewat Number().

const PERCENT = /^(\d{1,3})(?:[.,](\d{1,2}))?$/;

/** `"10"` → 1000, `"5,5"` → 550, `"12.25"` → 1225; lebih dari 2 desimal, kosong, atau bukan angka → null. */
export function percentToBp(text: string): number | null {
  const m = PERCENT.exec(text.trim());
  if (!m) return null;
  const [, whole = '0', frac = ''] = m;
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/** 1000 → `"10"`, 550 → `"5,5"`, 1225 → `"12,25"` (desimal koma, id-ID). */
export function bpToPercent(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const frac = String(bp % 100)
    .padStart(2, '0')
    .replace(/0+$/, '');
  return frac === '' ? String(whole) : `${String(whole)},${frac}`;
}
