// SIT + keamanan E1 terhadap API yang BERJALAN (bukan mock). Tanpa dependensi: `node --test tests/security/`.
//
// Env:  E2E_API_URL (default http://localhost:3000)
//       E2E_DEVICE_TOKEN_KOTA  (KOTA·SNP·K1)   E2E_DEVICE_TOKEN_SINAR (SINAR·SNP·K1)   — dari `db:seed:e1`
//       E2E_DEVICE_TOKEN_KOTA_K2 (KOTA·SNP·K2)  E2E_DEVICE_TOKEN_KOTA_KMG (KOTA·KMG·K1)
//       E2E_DEVICE_TOKEN_SINAR_K9 (SINAR·SNP·K9, revoked)
// API mati / token kosong → test dilewati dengan alasan jelas (skip bersyarat saat runtime, bukan `.skip` permanen).
// Catatan: uji lockout mengunci Joko (KOTA·KMG) selama `auth.pin_lock_minutes` (default 15 mnt); jalan ulang dalam
// jendela itu tetap lulus (menerima status sudah terkunci).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { before, describe, test } from 'node:test';

const BASE = (process.env.E2E_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const T = {
  kota: process.env.E2E_DEVICE_TOKEN_KOTA,
  sinar: process.env.E2E_DEVICE_TOKEN_SINAR,
  kotaK2: process.env.E2E_DEVICE_TOKEN_KOTA_K2,
  kotaKmg: process.env.E2E_DEVICE_TOKEN_KOTA_KMG,
  sinarK9: process.env.E2E_DEVICE_TOKEN_SINAR_K9,
};
// ID tetap seed E1 (`packages/contracts/src/fixtures/e1.ts`, E1_IDS).
const v7 = (s) => `01a22ee6-b000-7000-8000-${s.padStart(12, '0')}`;
const ID = {
  tenantA: v7('a00000'),
  outletA: v7('a10000'),
  sari: v7('a10001'),
  bima: v7('a10002'),
  joko: v7('a20001'),
  dewi: v7('b10001'),
  aMedium: v7('a0e001'),
  aLarge: v7('a0e002'),
  bMedium: v7('b0e001'),
  bLarge: v7('b0e002'),
};

/** UUIDv7 (idempotency key) tanpa dependensi. */
function uuidv7() {
  const b = randomBytes(16);
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

async function call(method, path, { auth, body, headers = {} } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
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

const loginCache = new Map();
async function pinLogin(deviceToken, userId, pin) {
  return call('POST', '/auth/pin', { auth: `Device ${deviceToken}`, body: { userId, pin } });
}
async function bearer(deviceToken, userId, pin) {
  const key = `${deviceToken}:${userId}`;
  if (!loginCache.has(key)) {
    const r = await pinLogin(deviceToken, userId, pin);
    assert.equal(r.status, 200, `login PIN gagal: ${r.text}`);
    loginCache.set(key, `Bearer ${r.json.accessToken}`);
  }
  return loginCache.get(key);
}
/** Pastikan perangkat punya shift open (buka bila belum). */
async function ensureShift(auth) {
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
const order = (auth, body, key = uuidv7()) =>
  call('POST', '/pos/orders', { auth, body, headers: { 'idempotency-key': key } });
const cartA = (tendered) => ({
  serviceType: 'take_away',
  lines: [
    { variantId: ID.aMedium, qty: 1 },
    { variantId: ID.aLarge, qty: 1 },
  ],
  payment: { kind: 'cash', tendered },
});
const cartB = (tendered) => ({
  serviceType: 'take_away',
  lines: [
    { variantId: ID.bMedium, qty: 2 },
    { variantId: ID.bLarge, qty: 1 },
  ],
  payment: { kind: 'cash', tendered },
});
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwtParts = (tok) =>
  tok.split('.').map((p, i) => (i < 2 ? JSON.parse(Buffer.from(p, 'base64url')) : p));

let skipReason;
before(async () => {
  try {
    const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) skipReason = `API ${BASE} tidak sehat (HTTP ${String(r.status)})`;
  } catch (e) {
    skipReason = `API ${BASE} tidak terjangkau (${e.cause?.code ?? e.message}); jalankan API + db:seed:e1 dulu`;
  }
  if (!skipReason && (!T.kota || !T.sinar))
    skipReason =
      'E2E_DEVICE_TOKEN_KOTA / E2E_DEVICE_TOKEN_SINAR kosong (salin dari keluaran db:seed:e1)';
});
/** Lewati test dengan alasan bila API mati / token yang dibutuhkan kosong. */
function guard(t, ...needed) {
  if (skipReason) return (t.skip(skipReason), true);
  const missing = needed.filter((k) => !T[k]);
  if (missing.length) return (t.skip(`token kosong: ${missing.join(', ')}`), true);
  return false;
}

describe('SIT E1 · angka uang (E1-seed §Angka acuan)', () => {
  test('KOTA·SNP C-1: 1 Medium + 1 Large, tunai 100.000 → ditagih 80.500, kembali 19.500', async (t) => {
    if (guard(t, 'kota')) return;
    const auth = await bearer(T.kota, ID.sari, '111111');
    await ensureShift(auth);
    const r = await order(auth, cartA(100000));
    assert.equal(r.status, 201, r.text);
    const o = r.json.order;
    assert.deepEqual(
      { ...o.totals, change: o.payment.change },
      {
        gross: 70000,
        discount: 0,
        net: 70000,
        taxableNet: 70000,
        serviceCharge: 3500,
        tax: 7350,
        rounding: -350,
        grandTotal: 80500,
        paid: 80500,
        change: 19500,
      },
    );
    assert.match(o.receiptNo, /^SNP-K1-\d{4,}$/);
  });

  test('SINAR·SNP include: 2 Medium + 1 Large → 89.000, PB1 8.091, kembali 11.000', async (t) => {
    if (guard(t, 'sinar')) return;
    const auth = await bearer(T.sinar, ID.dewi, '111111');
    await ensureShift(auth);
    const r = await order(auth, cartB(100000));
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.order.totals.grandTotal, 89000);
    assert.equal(r.json.order.totals.tax, 8091);
    assert.equal(r.json.order.payment.change, 11000);
  });

  test('uang kurang → 422 INSUFFICIENT_TENDER + payable 80.500', async (t) => {
    if (guard(t, 'kota')) return;
    const auth = await bearer(T.kota, ID.sari, '111111');
    await ensureShift(auth);
    const r = await order(auth, cartA(80000));
    assert.equal(r.status, 422, r.text);
    assert.equal(r.json.code, 'INSUFFICIENT_TENDER');
    assert.equal(Number(r.json.details?.payable), 80500);
  });
});

describe('Keamanan E1 · idempotensi', () => {
  test('kunci sama + body sama → Idempotent-Replayed: true, order & nomor nota sama', async (t) => {
    if (guard(t, 'kota')) return;
    const auth = await bearer(T.kota, ID.sari, '111111');
    await ensureShift(auth);
    const key = uuidv7();
    const a = await order(auth, cartA(100000), key);
    const b = await order(auth, cartA(100000), key);
    assert.equal(a.status, 201, a.text);
    assert.equal(b.status, 201, b.text);
    assert.equal(b.headers.get('idempotent-replayed'), 'true');
    assert.equal(b.json.order.id, a.json.order.id);
    assert.equal(b.json.order.receiptSeq, a.json.order.receiptSeq);
    const c = await order(auth, cartA(100000));
    assert.equal(
      c.json.order.receiptSeq,
      a.json.order.receiptSeq + 1,
      'replay tidak boleh memakan nomor nota',
    );
  });

  test('kunci sama + body berbeda → ditolak (bukan order baru, bukan respons lama)', async (t) => {
    if (guard(t, 'kota')) return;
    const auth = await bearer(T.kota, ID.sari, '111111');
    await ensureShift(auth);
    const key = uuidv7();
    const a = await order(auth, cartA(100000), key);
    assert.equal(a.status, 201, a.text);
    const b = await order(auth, cartA(200000), key);
    assert.ok(b.status >= 400 && b.status < 500, `harus 4xx, dapat ${String(b.status)} ${b.text}`);
    assert.notEqual(b.headers.get('idempotent-replayed'), 'true');
  });

  test('dua request bersamaan kunci sama → tepat satu order', async (t) => {
    if (guard(t, 'kota')) return;
    const auth = await bearer(T.kota, ID.sari, '111111');
    await ensureShift(auth);
    const key = uuidv7();
    const rs = await Promise.all([1, 2, 3].map(() => order(auth, cartA(100000), key)));
    const ok = rs.filter((r) => r.status === 201);
    assert.ok(ok.length >= 1, rs.map((r) => r.text).join('\n'));
    assert.equal(
      new Set(ok.map((r) => r.json.order.id)).size,
      1,
      'lebih dari satu order untuk satu kunci',
    );
  });

  test('kunci milik KOTA dipakai SINAR → tidak mengembalikan respons KOTA', async (t) => {
    if (guard(t, 'kota', 'sinar')) return;
    const a = await bearer(T.kota, ID.sari, '111111');
    const b = await bearer(T.sinar, ID.dewi, '111111');
    await ensureShift(a);
    await ensureShift(b);
    const key = uuidv7();
    const ra = await order(a, cartA(100000), key);
    assert.equal(ra.status, 201, ra.text);
    const rb = await order(b, cartA(100000), key);
    assert.notEqual(rb.headers.get('idempotent-replayed'), 'true');
    assert.ok(!rb.text.includes(ra.json.order.id), 'respons KOTA bocor ke SINAR');
  });
});

describe('Keamanan E1 · isolasi tenant (IDOR)', () => {
  test('SINAR memesan varian KOTA → 422 VARIANT_NOT_FOUND, tanpa data KOTA', async (t) => {
    if (guard(t, 'sinar')) return;
    const b = await bearer(T.sinar, ID.dewi, '111111');
    await ensureShift(b);
    const r = await order(b, cartA(100000));
    assert.equal(r.status, 422, r.text);
    assert.equal(r.json.code, 'VARIANT_NOT_FOUND');
    assert.ok(!/Aren|Palm/i.test(r.text));
  });

  test('perangkat KOTA login PIN dengan userId Dewi (SINAR) → ditolak', async (t) => {
    if (guard(t, 'kota')) return;
    const r = await pinLogin(T.kota, ID.dewi, '111111');
    assert.equal(r.status, 401, r.text);
    assert.equal(r.json.accessToken, undefined);
  });

  test('daftar staf & katalog SINAR tidak memuat data KOTA', async (t) => {
    if (guard(t, 'sinar')) return;
    const staff = await call('GET', '/pos/staff', { auth: `Device ${T.sinar}` });
    assert.equal(staff.status, 200, staff.text);
    assert.ok(!/Sari|Bima|Rina|Joko/.test(staff.text), staff.text);
    const cat = await call('GET', '/pos/catalog', {
      auth: await bearer(T.sinar, ID.dewi, '111111'),
    });
    assert.equal(cat.status, 200, cat.text);
    assert.ok(!cat.text.includes(ID.aMedium) && !/Aren/.test(cat.text));
  });

  test('shift: SINAR hanya melihat shift perangkatnya; header/body tenant diabaikan atau ditolak', async (t) => {
    if (guard(t, 'kota', 'sinar')) return;
    const a = await bearer(T.kota, ID.sari, '111111');
    const b = await bearer(T.sinar, ID.dewi, '111111');
    const shiftA = await ensureShift(a);
    const cur = await call('GET', `/shifts/current?outletId=${ID.outletA}&tenantId=${ID.tenantA}`, {
      auth: b,
      headers: { 'x-tenant-id': ID.tenantA, 'x-outlet-id': ID.outletA },
    });
    assert.equal(cur.status, 200, cur.text);
    assert.ok(
      !cur.text.includes(shiftA.id) && !cur.text.includes(ID.outletA),
      'shift KOTA terlihat oleh SINAR',
    );
    const mass = await order(b, { ...cartB(100000), tenantId: ID.tenantA, outletId: ID.outletA });
    assert.equal(mass.status, 400, `field tenant/outlet di body harus 400 (strict): ${mass.text}`);
  });

  test('buka shift di KOTA·K2 memakai id shift milik SINAR → tidak membocorkan / memakai shift SINAR', async (t) => {
    if (guard(t, 'kotaK2', 'sinar')) return;
    const b = await bearer(T.sinar, ID.dewi, '111111');
    const shiftB = await ensureShift(b);
    const a2 = await bearer(T.kotaK2, ID.sari, '111111');
    const r = await call('POST', '/shifts/open', {
      auth: a2,
      body: { id: shiftB.id, openingFloat: 0 },
    });
    assert.ok(r.status !== 200, `200 = mengembalikan shift SINAR sebagai kirim ulang: ${r.text}`);
    assert.ok(r.status < 500, `harus 4xx terkendali, bukan ${String(r.status)}: ${r.text}`);
    assert.ok(!r.text.includes('b10000'), 'data outlet SINAR bocor');
  });
});

describe('Keamanan E1 · auth', () => {
  test('perangkat dicabut (SINAR·K9) → 401 di daftar staf dan login PIN', async (t) => {
    if (guard(t, 'sinarK9')) return;
    const s = await call('GET', '/pos/staff', { auth: `Device ${T.sinarK9}` });
    assert.equal(s.status, 401, s.text);
    const l = await pinLogin(T.sinarK9, ID.dewi, '111111');
    assert.equal(l.status, 401, l.text);
  });

  test('JWT diubah (tid → KOTA), alg:none, sampah, token perangkat sebagai Bearer → 401', async (t) => {
    if (guard(t, 'sinar')) return;
    const b = (await bearer(T.sinar, ID.dewi, '111111')).slice('Bearer '.length);
    const [h, p, sig] = jwtParts(b);
    const forged = `${b64url(h)}.${b64url({ ...p, tid: ID.tenantA, oid: ID.outletA })}.${sig}`;
    const none = `${b64url({ ...h, alg: 'none' })}.${b64url({ ...p, tid: ID.tenantA })}.`;
    for (const auth of [
      `Bearer ${forged}`,
      `Bearer ${none}`,
      'Bearer abc.def.ghi',
      `Bearer ${T.sinar}`,
    ]) {
      const r = await call('GET', '/shifts/current', { auth });
      assert.equal(r.status, 401, `${auth.slice(0, 20)}… → ${String(r.status)} ${r.text}`);
    }
    const devForged = T.sinar.split('.');
    devForged[1] = b64url({ ...jwtParts(T.sinar)[1], tid: ID.tenantA });
    const d = await call('GET', '/pos/staff', { auth: `Device ${devForged.join('.')}` });
    assert.equal(d.status, 401, d.text);
  });

  test('barista (Bima) tidak boleh buka shift / order → 403', async (t) => {
    if (guard(t, 'kotaK2')) return;
    const auth = await bearer(T.kotaK2, ID.bima, '222222');
    const r = await call('POST', '/shifts/open', { auth, body: { id: uuidv7(), openingFloat: 0 } });
    assert.equal(r.status, 403, r.text);
    const o = await order(auth, cartA(100000));
    assert.ok([403, 409].includes(o.status), o.text);
  });

  test('PIN salah berulang → PIN_LOCKED; PIN benar pun ditolak selama terkunci', async (t) => {
    if (guard(t, 'kotaKmg')) return;
    let last;
    for (let i = 0; i < 6; i++) {
      last = await pinLogin(T.kotaKmg, ID.joko, '000000');
      if (last.json?.code === 'PIN_LOCKED') break;
      assert.equal(last.json?.code, 'INVALID_CREDENTIALS', last.text);
    }
    assert.equal(last.json?.code, 'PIN_LOCKED', `tidak terkunci setelah 6 percobaan: ${last.text}`);
    const ok = await pinLogin(T.kotaKmg, ID.joko, '333333');
    assert.equal(ok.json?.code, 'PIN_LOCKED', ok.text);
    assert.equal(ok.json?.accessToken, undefined);
  });

  test('validasi: tendered negatif / sangat besar, qty 0 / 1000, unitPrice dari klien → 400', async (t) => {
    if (guard(t, 'kota')) return;
    const auth = await bearer(T.kota, ID.sari, '111111');
    await ensureShift(auth);
    const bad = [
      cartA(-1),
      cartA(1e20),
      cartA(100000.5),
      { ...cartA(100000), lines: [{ variantId: ID.aMedium, qty: 0 }] },
      { ...cartA(100000), lines: [{ variantId: ID.aMedium, qty: 1000 }] },
      { ...cartA(100000), lines: [{ variantId: ID.aMedium, qty: 1, unitPrice: 1 }] },
      { ...cartA(100000), payment: { kind: 'qris', tendered: 100000 } },
    ];
    for (const body of bad) {
      const r = await order(auth, body);
      assert.equal(
        r.status,
        400,
        `${JSON.stringify(body).slice(0, 120)} → ${String(r.status)} ${r.text}`,
      );
    }
    const noKey = await call('POST', '/pos/orders', { auth, body: cartA(100000) });
    assert.ok(noKey.status >= 400 && noKey.status < 500, `tanpa Idempotency-Key: ${noKey.text}`);
  });

  test('CORS: origin asing tidak diberi Access-Control-Allow-Origin', async (t) => {
    if (guard(t)) return;
    const r = await call('OPTIONS', '/pos/orders', {
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    });
    assert.notEqual(r.headers.get('access-control-allow-origin'), 'https://evil.example');
    assert.notEqual(r.headers.get('access-control-allow-origin'), '*');
  });
});
