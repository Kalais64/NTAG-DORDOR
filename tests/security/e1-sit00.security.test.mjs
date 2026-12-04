// SIT-00 · butir keamanan E1 yang BELUM diuji `e1-api.security.test.mjs` / `e1-isolation-input.security.test.mjs`:
// access token kedaluwarsa di tengah order + kirim ulang dengan Idempotency-Key sama, header keamanan tambahan
// (QA-E1-01), oracle ID_CONFLICT (QA-E1-02). Env & skip dinamis: `./lib/e1-client.mjs`.
// Opsional: E2E_AUTH_JWT_KEYS = nilai AUTH_JWT_KEYS API uji LOKAL (kunci sementara) → token kedaluwarsa dengan
// tanda tangan SAH; kosong → uji kedaluwarsa asli di-skip beralasan, uji idempotensi memakai token `exp` diubah.
// Jalankan berurutan: `node --test --test-concurrency=1 tests/security/ tests/sit/` (file berbagi perangkat seed).
import assert from 'node:assert/strict';
import { createPrivateKey, sign } from 'node:crypto';
import { describe, test } from 'node:test';

import {
  ID,
  PIN,
  T,
  assertApiError,
  b64url,
  bearer,
  call,
  cartB,
  ensureShift,
  guard,
  jwtParts,
  order,
  pinLogin,
  uuidv7,
  setupApiProbe,
} from './lib/e1-client.mjs';

setupApiProbe(['kota', 'sinar']);

const nowS = () => Math.floor(Date.now() / 1000);

/** Token akses yang sudah lewat `exp`, ditandatangani kunci aktif API uji (null bila kunci tidak diberikan). */
function mintExpired(validBearer) {
  const spec = process.env.E2E_AUTH_JWT_KEYS?.split(',')[0]?.trim();
  if (!spec) return null;
  const sep = spec.indexOf(':');
  const key = createPrivateKey({
    key: Buffer.from(spec.slice(sep + 1), 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  const [header, payload] = jwtParts(validBearer.replace(/^Bearer /, ''));
  const input = `${b64url({ ...header, kid: spec.slice(0, sep) })}.${b64url({ ...payload, iat: nowS() - 1000, exp: nowS() - 60 })}`;
  return `Bearer ${input}.${sign(null, Buffer.from(input), key).toString('base64url')}`;
}

/** Token dengan `exp` dimundurkan tanpa tanda tangan ulang (selalu tersedia). */
function tamperedExpired(validBearer) {
  const [h, p, s] = validBearer.replace(/^Bearer /, '').split('.');
  const payload = JSON.parse(Buffer.from(p, 'base64url'));
  return `Bearer ${h}.${b64url({ ...payload, exp: nowS() - 60 })}.${s}`;
}

describe('SIT-00 · token akses kedaluwarsa di tengah order (BP-04, CORE_IAM-001)', () => {
  test('token kedaluwarsa bertanda tangan sah → 401 UNAUTHENTICATED di order, shift, katalog', async (t) => {
    if (guard(t, 'sinar')) return;
    const valid = await bearer(T.sinar, ID.dewi, PIN.dewi);
    const expired = mintExpired(valid);
    if (!expired)
      return t.skip(
        'E2E_AUTH_JWT_KEYS kosong (kunci API uji lokal) — token kedaluwarsa asli tidak bisa dibuat',
      );
    await ensureShift(valid);
    assertApiError(await order(expired, cartB(100000)), 401, 'UNAUTHENTICATED');
    assertApiError(
      await call('POST', '/shifts/open', { auth: expired, body: { id: uuidv7() } }),
      401,
      'UNAUTHENTICATED',
    );
    assertApiError(await call('GET', '/pos/catalog', { auth: expired }), 401, 'UNAUTHENTICATED');
  });

  test('401 tidak memakan Idempotency-Key: login PIN ulang + kunci sama → 201 asli, nota +1; kirim lagi → replay', async (t) => {
    if (guard(t, 'sinar')) return;
    const first = await pinLogin(T.sinar, ID.dewi, PIN.dewi);
    assert.equal(first.status, 200, first.text);
    const valid = `Bearer ${first.json.accessToken}`;
    await ensureShift(valid);
    const before = await order(valid, cartB(100000));
    assert.equal(before.status, 201, before.text);
    const key = uuidv7();
    const dead = mintExpired(valid) ?? tamperedExpired(valid);
    assertApiError(await order(dead, cartB(100000), key), 401, 'UNAUTHENTICATED');
    const relog = await pinLogin(T.sinar, ID.dewi, PIN.dewi);
    assert.equal(relog.status, 200, relog.text);
    const fresh = `Bearer ${relog.json.accessToken}`;
    const a = await order(fresh, cartB(100000), key);
    assert.equal(a.status, 201, a.text);
    assert.notEqual(
      a.headers.get('idempotent-replayed'),
      'true',
      'respons 401 tersimpan sebagai respons idempoten',
    );
    assert.equal(
      a.json.order.receiptSeq,
      before.json.order.receiptSeq + 1,
      '401 memakan nomor nota',
    );
    const b = await order(fresh, cartB(100000), key);
    assert.equal(b.headers.get('idempotent-replayed'), 'true');
    assert.equal(b.json.order.id, a.json.order.id);
  });

  test('respons order hilang lalu token diganti (login ulang) → kunci sama = replay, tidak ada order dobel', async (t) => {
    if (guard(t, 'sinar')) return;
    const r1 = await pinLogin(T.sinar, ID.dewi, PIN.dewi);
    const tok1 = `Bearer ${r1.json.accessToken}`;
    await ensureShift(tok1);
    const key = uuidv7();
    const a = await order(tok1, cartB(100000), key); // anggap respons ini tidak sampai ke tablet
    assert.equal(a.status, 201, a.text);
    await new Promise((r) => setTimeout(r, 1100)); // iat berbeda → token kedua benar-benar lain
    const r2 = await pinLogin(T.sinar, ID.dewi, PIN.dewi);
    const tok2 = `Bearer ${r2.json.accessToken}`;
    assert.notEqual(tok2, tok1);
    const b = await order(tok2, cartB(100000), key);
    assert.equal(b.status, 201, b.text);
    assert.equal(b.headers.get('idempotent-replayed'), 'true');
    assert.equal(b.json.order.id, a.json.order.id);
    assert.equal(b.json.order.receiptNo, a.json.order.receiptNo);
    const c = await order(tok2, cartB(100000));
    assert.equal(c.json.order.receiptSeq, a.json.order.receiptSeq + 1, 'replay memakan nomor nota');
  });
});

describe('SIT-00 · header keamanan tambahan (QA-E1-01, ASVS V14.4) — GAGAL sampai diperbaiki', () => {
  test('Referrer-Policy pada respons token; nosniff juga pada respons galat & data; tanpa X-Powered-By', async (t) => {
    if (guard(t, 'kota')) return;
    const login = await pinLogin(T.kota, ID.sari, PIN.sari);
    assert.equal(login.status, 200, login.text);
    const responses = {
      'POST /auth/pin': login,
      'GET /pos/staff': await call('GET', '/pos/staff', { auth: `Device ${T.kota}` }),
      'GET /pos/catalog 401': await call('GET', '/pos/catalog'),
    };
    const missing = [];
    if (!login.headers.get('referrer-policy')) missing.push('POST /auth/pin: Referrer-Policy');
    for (const [name, r] of Object.entries(responses)) {
      if (r.headers.get('x-content-type-options') !== 'nosniff') missing.push(`${name}: nosniff`);
      if (r.headers.get('x-powered-by'))
        missing.push(`${name}: X-Powered-By=${r.headers.get('x-powered-by')}`);
    }
    assert.deepEqual(missing, [], `header kurang/berlebih: ${missing.join('; ')}`);
  });
});

describe('SIT-00 · oracle ID_CONFLICT (QA-E1-02) — GAGAL sampai diperbaiki', () => {
  test('buka shift dengan ID shift milik SINAR tidak boleh dibedakan dari ID yang belum ada', async (t) => {
    if (guard(t, 'kotaK2', 'sinar')) return;
    const shiftB = await ensureShift(await bearer(T.sinar, ID.dewi, PIN.dewi));
    const a2 = await bearer(T.kotaK2, ID.sari, PIN.sari);
    const cur = await call('GET', '/shifts/current', { auth: a2 });
    if (cur.json?.shift)
      return t.skip(
        'KOTA·K2 sudah punya shift open (jalan ulang); oracle hanya tampak di perangkat tanpa shift',
      );
    const r = await call('POST', '/shifts/open', {
      auth: a2,
      body: { id: shiftB.id, openingFloat: 0 },
    });
    // ID UUIDv7 yang belum ada di tenant ini → 201 (shift baru). ID milik tenant lain → saat ini 409 ID_CONFLICT,
    // sehingga keberadaan ID di tenant lain bisa disimpulkan. Harapan: PK (tenant_id, id) atau respons setara.
    assert.notEqual(
      r.json?.code,
      'ID_CONFLICT',
      `oracle lintas tenant: ${String(r.status)} ${r.text}`,
    );
    assert.ok(!r.text.includes(ID.outletB) && !r.text.includes(ID.tenantB), 'data SINAR bocor');
  });
});
