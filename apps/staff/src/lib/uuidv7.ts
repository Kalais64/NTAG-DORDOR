const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * UUIDv7 (RFC 9562): 48 bit milidetik Unix + 74 bit acak. Dipakai sebagai ID shift dan
 * `Idempotency-Key`; server tidak pernah memakai timestamp-nya sebagai jam transaksi.
 */
export function uuidv7(now: number = Date.now()): string {
  const t = now.toString(16).padStart(12, '0').slice(-12);
  const r = hex(crypto.getRandomValues(new Uint8Array(10)));
  const variant = (8 + (parseInt(r.charAt(3), 16) % 4)).toString(16);
  return `${t.slice(0, 8)}-${t.slice(8)}-7${r.slice(0, 3)}-${variant}${r.slice(4, 7)}-${r.slice(7, 19)}`;
}
