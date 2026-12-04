// SIT-00 · keamanan tambahan E1 (melengkapi `e1-api.security.test.mjs`, tanpa duplikasi):
// IDOR arah KOTA → SINAR + probe route by-id, auth wajib di semua endpoint, format Idempotency-Key, injeksi/validasi
// input (harus 4xx terkendali, bukan 500), header keamanan (QA-E1-01). Env & skip dinamis: `./lib/e1-client.mjs`.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  ID,
  PIN,
  T,
  assertApiError,
  bearer,
  call,
  cartA,
  cartB,
  ensureShift,
  guard,
  order,
  pinLogin,
  setupApiProbe,
} from './lib/e1-client.mjs';

setupApiProbe(['kota', 'sinar']);

const no5xx = (r, what) => {
  assert.ok(
    r.status >= 400 && r.status < 500,
    `${what} → ${String(r.status)} ${r.text.slice(0, 200)}`,
  );
  assert.ok(
    !/\bat \w+ \(|node_modules|SQLSTATE|syntax error at/i.test(r.text),
    `${what} bocor detail: ${r.text}`,
  );
};

describe('Keamanan SIT-00 · isolasi tenant KOTA → SINAR', () => {
  test('KOTA memesan varian SINAR → 422 VARIANT_NOT_FOUND, tanpa nama/harga SINAR', async (t) => {
    if (guard(t, 'kota')) return;
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    await ensureShift(a);
    const r = await order(a, cartB(100000));
    assertApiError(r, 422, 'VARIANT_NOT_FOUND');
    assert.ok(!/Americano|28000|33000/.test(r.text), r.text);
  });

  test('campuran varian KOTA + SINAR dalam satu keranjang → ditolak seluruhnya, tak ada order', async (t) => {
    if (guard(t, 'kota')) return;
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    await ensureShift(a);
    const body = { ...cartA(200000), lines: [...cartA(0).lines, { variantId: ID.bLarge, qty: 1 }] };
    const r = await order(a, body);
    assertApiError(r, 422, 'VARIANT_NOT_FOUND');
    assert.deepEqual(r.json.details?.variantIds, [ID.bLarge]);
  });

  test('ID order/shift/produk SINAR lewat path by-id dengan token KOTA → 404, tanpa data SINAR', async (t) => {
    if (guard(t, 'kota', 'sinar')) return;
    const b = await bearer(T.sinar, ID.dewi, PIN.dewi);
    const shiftB = await ensureShift(b);
    const ob = await order(b, cartB(100000));
    assert.equal(ob.status, 201, ob.text);
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    const probes = [
      `/pos/orders/${ob.json.order.id}`,
      `/orders/${ob.json.order.id}`,
      `/shifts/${shiftB.id}`,
      `/pos/catalog/${ID.bProduct}`,
      `/pos/catalog?outletId=${ID.outletB}&tenantId=${ID.tenantB}`,
    ];
    for (const p of probes) {
      const r = await call('GET', p, { auth: a, headers: { 'x-tenant-id': ID.tenantB } });
      assert.ok(r.status === 404 || r.status === 200, `${p} → ${String(r.status)}`);
      // 404 rute bawaan Fastify memantulkan path permintaan ("Cannot GET <url>"): ID yang dikirim penyerang sendiri
      // bukan kebocoran, jadi path dibuang dulu sebelum dicek. Data SINAR lain (nota, nama) tetap tidak boleh muncul.
      const body = r.text.split(`/api${p}`).join('');
      for (const leak of [
        ob.json.order.id,
        shiftB.id,
        ob.json.order.receiptNo,
        'Americano',
        'Pettarani',
      ])
        assert.ok(!body.includes(leak), `${p} membocorkan "${leak}": ${r.text.slice(0, 200)}`);
    }
  });
});

describe('Keamanan SIT-00 · auth wajib', () => {
  test('tanpa Authorization / skema salah → 401 di semua endpoint E1', async (t) => {
    if (guard(t, 'kota')) return;
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    const cases = [
      ['GET', '/pos/staff', undefined],
      ['POST', '/auth/pin', undefined],
      ['GET', '/pos/catalog', undefined],
      ['GET', '/shifts/current', undefined],
      ['POST', '/shifts/open', undefined],
      ['POST', '/pos/orders', undefined],
      ['GET', '/pos/catalog', `Device ${T.kota}`], // token perangkat di endpoint Bearer
      ['GET', '/pos/catalog', `Basic ${Buffer.from('a:b').toString('base64')}`],
    ];
    for (const [m, p, auth] of cases) {
      const r = await call(m, p, { auth, body: m === 'POST' ? {} : undefined });
      assert.equal(
        r.status,
        401,
        `${m} ${p} (${String(auth).slice(0, 12)}) → ${String(r.status)} ${r.text}`,
      );
    }
  });

  test('access token PIN di GET /pos/staff diterima (CORE_IAM-001 AC3) tetapi hanya staf outlet sendiri', async (t) => {
    if (guard(t, 'kota')) return;
    const r = await call('GET', '/pos/staff', { auth: await bearer(T.kota, ID.sari, PIN.sari) });
    assert.equal(r.status, 200, r.text);
    for (const leak of ['Dewi', 'Andi', 'Pettarani', ID.tenantB, ID.outletB])
      assert.ok(!r.text.includes(leak), leak);
  });

  test('perangkat dicabut (SINAR·K9) juga ditolak di katalog/shift', async (t) => {
    if (guard(t, 'sinarK9')) return;
    for (const p of ['/pos/catalog', '/shifts/current']) {
      const r = await call('GET', p, { auth: `Device ${T.sinarK9}` });
      assert.equal(r.status, 401, `${p}: ${r.text}`);
    }
  });
});

describe('Keamanan SIT-00 · idempotensi & injeksi input', () => {
  test('Idempotency-Key bukan UUIDv7 (v4, SQLi, kosong, panjang) → 400, tanpa order', async (t) => {
    if (guard(t, 'kota')) return;
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    await ensureShift(a);
    for (const key of [
      '3b241101-e2bb-4255-8caf-4136c566a962',
      "' OR 1=1 --",
      ' ',
      'x'.repeat(5000),
    ]) {
      const r = await order(a, cartA(100000), key);
      no5xx(r, `key ${key.slice(0, 20)}`);
      assert.equal(r.status, 400, r.text);
    }
  });

  test('label berisi SQL/HTML disimpan apa adanya (parameterized), batas panjang ditegakkan', async (t) => {
    if (guard(t, 'kota')) return;
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    await ensureShift(a);
    const sqli = "Meja 1'); DROP TABLE x;--";
    const ok = await order(a, { ...cartA(100000), label: sqli });
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.json.order.label, sqli);
    const xss = await order(a, { ...cartA(100000), label: '<img src=x onerror=alert(1)>' });
    assert.equal(xss.status, 201, xss.text);
    assert.equal(xss.headers.get('content-type')?.split(';')[0], 'application/json');
    for (const label of ['x'.repeat(41), 'x'.repeat(200_000), '   ']) {
      const r = await order(a, { ...cartA(100000), label });
      no5xx(r, `label ${String(label.length)}`);
    }
  });

  test('JSON tipe salah / rusak / prototype pollution → 4xx (Zod strict), tidak pernah 500', async (t) => {
    if (guard(t, 'kota')) return;
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    await ensureShift(a);
    const bodies = [
      '{"serviceType":"take_away",',
      '[]',
      'null',
      '"x"',
      { ...cartA(100000), lines: { 0: { variantId: ID.aMedium, qty: 1 } } },
      { ...cartA(100000), lines: [{ variantId: ID.aMedium, qty: '1' }] },
      { ...cartA(100000), lines: [{ variantId: "' OR '1'='1", qty: 1 }] },
      { ...cartA(100000), lines: [] },
      { ...cartA(100000), payment: { kind: 'cash', tendered: '100000' } },
      { ...cartA(100000), payment: { kind: 'cash', tendered: 2 ** 53 } },
      { ...cartA(100000), serviceType: 'delivery' },
      JSON.parse(
        `{"serviceType":"take_away","lines":[{"variantId":"${ID.aMedium}","qty":1}],` +
          '"payment":{"kind":"cash","tendered":100000},"__proto__":{"isAdmin":true}}',
      ),
      '{"serviceType":"take_away","constructor":{"prototype":{"x":1}}}',
    ];
    for (const body of bodies) {
      const r = await order(a, body);
      no5xx(r, JSON.stringify(body).slice(0, 80));
    }
    const plain = await call('POST', '/pos/orders', {
      auth: a,
      body: 'a=1',
      headers: {
        'content-type': 'text/plain',
        'idempotency-key': '0190a000-0000-7000-8000-000000000001',
      },
    });
    no5xx(plain, 'text/plain');
  });

  test('login PIN: userId/pin tipe salah atau SQLi → 400 VALIDATION, tanpa token', async (t) => {
    if (guard(t, 'kota')) return;
    const bodies = [
      { userId: "' OR 1=1 --", pin: '111111' },
      { userId: ID.sari, pin: 111111 },
      { userId: ID.sari, pin: '1111111' },
      { userId: ID.sari, pin: "1' OR'1" },
      { userId: ID.sari, pin: '111111', tenantId: ID.tenantB },
      { userId: [ID.sari], pin: '111111' },
    ];
    for (const body of bodies) {
      const r = await call('POST', '/auth/pin', { auth: `Device ${T.kota}`, body });
      assertApiError(r, 400, 'VALIDATION');
      assert.equal(r.json.accessToken, undefined);
    }
  });
});

describe('Keamanan SIT-00 · header respons (QA-E1-01, ASVS V14.4)', () => {
  // Diharapkan GAGAL sampai QA-E1-01 diperbaiki (backend: header di create-app). Jangan di-skip.
  test('respons berisi access token: nosniff + Cache-Control no-store', async (t) => {
    if (guard(t, 'kota')) return;
    const r = await pinLogin(T.kota, ID.sari, PIN.sari);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.match(r.headers.get('cache-control') ?? '', /no-store/);
  });
});
