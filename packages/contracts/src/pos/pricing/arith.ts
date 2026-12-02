import type { Rupiah } from '../../common/rupiah.js';

/** Basis poin: 10000 bp = 100%. */
export const BP = 10_000n;

/** Qty `numeric(14,4)` disimpan sebagai bilangan bulat ×10⁴. */
export const QTY_SCALE = 10_000n;

/** Qty desimal ≥ 0, maks 10 digit bulat dan 4 digit pecahan (sesuai `numeric(14,4)`). */
export const QTY_PATTERN = /^(0|[1-9]\d{0,9})(?:\.(\d{1,4}))?$/;

/** r(num ÷ den): pembulatan ke rupiah terdekat, setengah ke atas. Syarat: num ≥ 0, den > 0. */
export function roundHalfUp(num: bigint, den: bigint): bigint {
  return (2n * num + den) / (2n * den);
}

/** Qty desimal → bilangan bulat ×10⁴; `null` bila format salah. */
export function parseQty(qty: string): bigint | null {
  const m = QTY_PATTERN.exec(qty);
  if (m === null) return null;
  const [, whole = '0', frac = ''] = m;
  return BigInt(whole) * QTY_SCALE + BigInt(frac.padEnd(4, '0'));
}

/** Bruto baris = r(harga × qty); `null` bila qty tidak valid. */
export function lineGross(unitPrice: Rupiah, qty: string): Rupiah | null {
  const scaled = parseQty(qty);
  return scaled === null ? null : roundHalfUp(unitPrice * scaled, QTY_SCALE);
}
