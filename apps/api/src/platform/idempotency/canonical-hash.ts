import { createHash } from 'node:crypto';

/**
 * JSON kanonik: kunci objek diurutkan rekursif, properti `undefined` dibuang (seperti JSON.stringify).
 * Body request berasal dari JSON, jadi nilai non-JSON (bigint, fungsi, simbol) adalah bug pemanggil → TypeError.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'undefined':
      return 'null';
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('angka non-finite bukan JSON');
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
      return `{${entries.join(',')}}`;
    }
    case 'bigint':
    case 'function':
    case 'symbol':
      break;
  }
  throw new TypeError(`nilai ${typeof value} bukan JSON`);
}

/**
 * `request_hash` = SHA-256 hex dari scope + parameter path + body kanonik (PLATFORM-003). Parameter path ikut agar
 * kunci yang dipakai ulang di `/orders/:id/pay` dengan `id` lain tidak menerima replay order sebelumnya.
 */
export function requestHash(
  scope: string,
  params: Readonly<Record<string, string>>,
  body: unknown,
): string {
  return createHash('sha256')
    .update(`${scope}\n${canonicalJson(params)}\n${canonicalJson(body)}`)
    .digest('hex');
}
