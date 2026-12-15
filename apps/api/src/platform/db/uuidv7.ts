import { randomBytes, randomInt } from 'node:crypto';

let lastMs = -1;
let seq = 0;

/**
 * UUIDv7 (RFC 9562): 48 bit milidetik Unix + 12 bit `rand_a` + 62 bit acak. PG16 belum punya `uuidv7()`, jadi dibuat di
 * aplikasi. `rand_a` = penghitung (RFC 9562 §6.2 metode 1) berbenih acak <2048 per milidetik dan naik +1 pada milidetik
 * yang sama, sehingga dalam satu proses urutan `id` = urutan pembuatan (mis. `audit_log` dibaca `order by id`);
 * `rand_b` tetap acak penuh.
 */
export function uuidv7(nowMs: number = Date.now()): string {
  if (nowMs === lastMs && seq < 0xfff) seq++;
  else {
    lastMs = nowMs;
    seq = randomInt(0x800);
  }
  const b = randomBytes(16);
  b.writeUIntBE(nowMs, 0, 6);
  b.writeUInt16BE(0x7000 | seq, 6);
  b.writeUInt8((b.readUInt8(8) & 0x3f) | 0x80, 8);
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
