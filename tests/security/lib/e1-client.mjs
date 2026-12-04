// Klien uji bersama untuk SIT (`tests/sit/`) dan keamanan (`tests/security/`) terhadap API E1 yang BERJALAN.
// Tanpa dependensi (Node 22: fetch, node:test, node:crypto). Bukan file test (tidak cocok pola `*.test.mjs`).
//
// Env:  SEDUHIN_API_URL  basis API termasuk prefix, mis. http://localhost:3000/api (menang bila diisi)
//       E2E_API_URL      origin API tanpa prefix (kompatibel lama; default http://localhost:3000)
//       E2E_DEVICE_TOKEN_KOTA  (KOTA·SNP·K1)   E2E_DEVICE_TOKEN_SINAR (SINAR·SNP·K1)   — dari `db:seed:e1`
//       E2E_DEVICE_TOKEN_KOTA_K2 (KOTA·SNP·K2)  E2E_DEVICE_TOKEN_KOTA_KMG (KOTA·KMG·K1)
//       E2E_DEVICE_TOKEN_SINAR_K9 (SINAR·SNP·K9, revoked)
// API mati / token kosong → test dilewati DINAMIS lewat `t.skip(alasan)` (bukan `.skip` permanen).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { before } from 'node:test';

const trim = (u) => u.replace(/\/+$/, '');
/** Basis API dengan prefix `/api` (kontrak `API_PREFIX`). */
export const API = process.env.SEDUHIN_API_URL
  ? trim(process.env.SEDUHIN_API_URL)
  : `${trim(process.env.E2E_API_URL ?? 'http://localhost:3000')}/api`;
/** `GET /health` berada di luar prefix (`create-app.ts`). */
export const HEALTH = `${API.replace(/\/api$/, '')}/health`;

export const T = {
  kota: process.env.E2E_DEVICE_TOKEN_KOTA,
  sinar: process.env.E2E_DEVICE_TOKEN_SINAR,
  kotaK2: process.env.E2E_DEVICE_TOKEN_KOTA_K2,
  kotaKmg: process.env.E2E_DEVICE_TOKEN_KOTA_KMG,
  sinarK9: process.env.E2E_DEVICE_TOKEN_SINAR_K9,
};

// ID tetap seed E1 (`packages/contracts/src/fixtures/e1.ts`, E1_IDS).
const v7 = (s) => `01a22ee6-b000-7000-8000-${s.padStart(12, '0')}`;
export const ID = {
  tenantA: v7('a00000'),
  tenantB: v7('b00000'),
  outletA: v7('a10000'),
  outletAKmg: v7('a20000'),
  outletB: v7('b10000'),
  rina: v7('a00001'),
  sari: v7('a10001'),
  bima: v7('a10002'),
  joko: v7('a20001'),
  andi: v7('b00001'),
  dewi: v7('b10001'),
  aProduct: v7('a0f001'),
  aMedium: v7('a0e001'),
  aLarge: v7('a0e002'),
  bProduct: v7('b0f001'),
  bMedium: v7('b0e001'),
  bLarge: v7('b0e002'),
};
export const PIN = {
  rina: '900001',
  sari: '111111',
  bima: '222222',
  joko: '333333',
  dewi: '111111',
};

/** UUIDv7 (idempotency key / id shift) tanpa dependensi. */
export function uuidv7() {
  const b = randomBytes(16);
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** `body` string dikirim apa adanya (uji JSON rusak); objek di-JSON-kan. */
export async function call(method, path, { auth, body, headers = {} } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(auth && { authorization: auth }),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, json, text };
}

export const pinLogin = (deviceToken, userId, pin) =>
  call('POST', '/auth/pin', { auth: `Device ${deviceToken}`, body: { userId, pin } });

const loginCache = new Map();
/** Header `Bearer <access token>` (di-cache per perangkat+staf dalam satu proses). */
export async function bearer(deviceToken, userId, pin) {
  const key = `${deviceToken}:${userId}`;
  if (!loginCache.has(key)) {
    const r = await pinLogin(deviceToken, userId, pin);
    assert.equal(r.status, 200, `login PIN gagal: ${r.text}`);
    loginCache.set(key, `Bearer ${r.json.accessToken}`);
  }
  return loginCache.get(key);
}

/** Pastikan perangkat punya shift open (buka dengan kas awal default bila belum). */
export async function ensureShift(auth) {
  const cur = await call('GET', '/shifts/current', { auth });
  assert.equal(cur.status, 200, cur.text);
  if (cur.json.shift) return cur.json.shift;
  const open = await call('POST', '/shifts/open', {
    auth,
    body: { id: uuidv7(), openingFloat: cur.json.defaultOpeningFloat },
  });
  assert.ok([200, 201].includes(open.status), `buka shift: ${open.text}`);
  return open.json;
}

export const order = (auth, body, key = uuidv7()) =>
  call('POST', '/pos/orders', { auth, body, headers: { 'idempotency-key': key } });

/** Keranjang acuan E1-seed: A = 1 Medium + 1 Large (Aren), B = 2 Medium + 1 Large (Americano). */
export const cartA = (tendered) => ({
  serviceType: 'take_away',
  lines: [
    { variantId: ID.aMedium, qty: 1 },
    { variantId: ID.aLarge, qty: 1 },
  ],
  payment: { kind: 'cash', tendered },
});
export const cartB = (tendered) => ({
  serviceType: 'take_away',
  lines: [
    { variantId: ID.bMedium, qty: 2 },
    { variantId: ID.bLarge, qty: 1 },
  ],
  payment: { kind: 'cash', tendered },
});

export const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
export const jwtParts = (tok) =>
  tok.split('.').map((p, i) => (i < 2 ? JSON.parse(Buffer.from(p, 'base64url')) : p));

/** Bentuk galat kontrak `{ code, message, details? }` (`ApiErrorSchema`) tanpa jejak stack/SQL. */
export function assertApiError(r, status, code) {
  assert.equal(r.status, status, r.text);
  assert.equal(typeof r.json?.code, 'string', `bukan ApiError: ${r.text}`);
  if (code) assert.equal(r.json.code, code, r.text);
  assert.ok(
    !/\bat \w|node_modules|\.ts:\d|SQLSTATE|syntax error at|relation "/i.test(r.text),
    r.text,
  );
}

let skipReason;
/** Pasang di tingkat modul file test: cek `/health` + token wajib sekali sebelum test. */
export function setupApiProbe(required = ['kota', 'sinar']) {
  before(async () => {
    try {
      const r = await fetch(HEALTH, { signal: AbortSignal.timeout(3000) });
      if (!r.ok) skipReason = `API tidak sehat di ${HEALTH} (HTTP ${String(r.status)})`;
    } catch (e) {
      skipReason =
        `API tidak tersedia di ${API} (${e.cause?.code ?? e.message}) — jalankan Postgres 5433 ` +
        '(`pnpm db:local:up`), migrate + `db:seed:e1`, API (`pnpm --filter @seduhin/api start`), ' +
        'lalu isi SEDUHIN_API_URL + E2E_DEVICE_TOKEN_*';
    }
    const missing = required.filter((k) => !T[k]);
    if (!skipReason && missing.length)
      skipReason = `token kosong: ${missing.map((k) => `T.${k}`).join(', ')} (salin dari keluaran db:seed:e1)`;
  });
}
/** Lewati test dengan alasan bila API mati / token yang dibutuhkan kosong. `true` = sudah di-skip. */
export function guard(t, ...needed) {
  if (skipReason) return (t.skip(skipReason), true);
  const missing = needed.filter((k) => !T[k]);
  if (missing.length) return (t.skip(`token kosong: ${missing.join(', ')}`), true);
  return false;
}
