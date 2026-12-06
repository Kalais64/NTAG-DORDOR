/** Daftar tetap segmen rahasia (PLATFORM-011); bentuk jamak `-s`/`-es` ikut. */
const SECRET_SEGMENTS = new Set([
  'password',
  'pin',
  'secret',
  'token',
  'credential',
  'apikey',
  'hash',
]);
export const REDACTED = '[redacted]';

/** Pecah nama kunci per segmen: batas camelCase, `_`, `-`, `.`; huruf kecil. */
export function keySegments(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_.-]+/)
    .filter((s) => s !== '')
    .map((s) => s.toLowerCase());
}

const isSecretWord = (w: string) =>
  SECRET_SEGMENTS.has(w) ||
  (w.endsWith('s') && SECRET_SEGMENTS.has(w.slice(0, -1))) ||
  (w.endsWith('es') && SECRET_SEGMENTS.has(w.slice(0, -2)));

/** Rahasia bila segmen terakhir, atau gabungan dua segmen terakhir, ada di daftar. */
export function isSecretKey(key: string): boolean {
  const seg = keySegments(key);
  const last = seg.at(-1);
  if (last === undefined) return false;
  return isSecretWord(last) || (seg.length >= 2 && isSecretWord(`${seg.at(-2) ?? ''}${last}`));
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
};

/** Salinan dalam dengan nilai kunci rahasia (seluruh nilainya, bertingkat) diganti `"[redacted]"`. Murni. */
export function redactSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v: unknown) => redactSecrets(v)) as T;
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = isSecretKey(k) ? REDACTED : redactSecrets(v);
  return out as T;
}
