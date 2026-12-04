// SIT-00 · alur E1 ujung ke ujung terhadap API BERJALAN: daftar staf → login PIN → buka shift → order tunai → nota.
// Dua kafe (KOTA exclude+SC+pembulatan 500, SINAR include · Asia/Makassar) + KOTA·KMG (setelan default, owner Rina).
// Angka = tabel "Angka acuan" `docs/stories/E1-seed.md`. Env & skip dinamis: `../security/lib/e1-client.mjs`.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  ID,
  PIN,
  T,
  bearer,
  call,
  cartA,
  cartB,
  ensureShift,
  guard,
  order,
  pinLogin,
  setupApiProbe,
  uuidv7,
} from '../security/lib/e1-client.mjs';

setupApiProbe(['kota', 'sinar']);

const RECEIPT_NO = /^[A-Z0-9]+-[A-Z0-9]+-\d{4,}$/; // RECEIPT_NO_PATTERN kontrak

const CAFES = [
  {
    name: 'KOTA·SNP·K1 (Sari)',
    token: 'kota',
    outlet: { code: 'SNP', name: 'Senopati', timezone: 'Asia/Jakarta' },
    staffIn: ['Sari'],
    staffOut: ['Dewi', 'Andi', 'Joko'],
    user: ID.sari,
    pin: PIN.sari,
    defaultFloat: 200000,
    cart: cartA,
    tendered: 100000,
    expect: {
      gross: 70000,
      discount: 0,
      net: 70000,
      taxableNet: 70000,
      serviceCharge: 3500,
      tax: 7350,
      rounding: -350,
      grandTotal: 80500,
      paid: 80500,
    },
    change: 19500,
    receiptPrefix: 'SNP-K1-',
  },
  {
    name: 'SINAR·SNP·K1 (Dewi)',
    token: 'sinar',
    outlet: { code: 'SNP', name: 'Pettarani', timezone: 'Asia/Makassar' },
    staffIn: ['Dewi'],
    staffOut: ['Sari', 'Rina', 'Bima', 'Joko'],
    user: ID.dewi,
    pin: PIN.dewi,
    defaultFloat: 0,
    cart: cartB,
    tendered: 100000,
    expect: {
      gross: 89000,
      net: 89000,
      serviceCharge: 0,
      tax: 8091,
      rounding: 0,
      grandTotal: 89000,
    },
    change: 11000,
    receiptPrefix: 'SNP-K1-',
  },
];

for (const c of CAFES) {
  describe(`SIT-00 · ${c.name}`, () => {
    test('BP-03/CORE_IAM-001 · daftar staf: outlet {code,name,timezone} + hanya staf outlet sendiri', async (t) => {
      if (guard(t, c.token)) return;
      const r = await call('GET', '/pos/staff', { auth: `Device ${T[c.token]}` });
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.json.outlet, c.outlet);
      const names = r.json.staff.map((s) => s.displayName);
      for (const n of c.staffIn) assert.ok(names.includes(n), `${n} tidak ada: ${r.text}`);
      for (const n of c.staffOut) assert.ok(!names.includes(n), `${n} bocor: ${r.text}`);
    });

    test('CORE_IAM-001 · login PIN → access token 900 dtk, peran kasir + izin E1', async (t) => {
      if (guard(t, c.token)) return;
      const r = await pinLogin(T[c.token], c.user, c.pin);
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.expiresIn, 900);
      assert.equal(r.json.user.id, c.user);
      assert.equal(r.json.user.roleCode, 'kasir');
      for (const p of ['shift.open', 'pos.order.create', 'pos.payment.cash'])
        assert.ok(r.json.user.permissions.includes(p), `izin ${p} hilang: ${r.text}`);
    });

    test('BP-03/CORE_SHIFT-001 · buka shift: kas awal default outlet, kirim ulang id sama → 200 data asli', async (t) => {
      if (guard(t, c.token)) return;
      const auth = await bearer(T[c.token], c.user, c.pin);
      const cur = await call('GET', '/shifts/current', { auth });
      assert.equal(cur.status, 200, cur.text);
      assert.equal(cur.json.defaultOpeningFloat, c.defaultFloat);
      if (cur.json.shift) {
        // Shift sudah open (jalan ulang): buka lagi dengan id baru → 409 SHIFT_ALREADY_OPEN + shiftId.
        const again = await call('POST', '/shifts/open', { auth, body: { id: uuidv7() } });
        assert.equal(again.status, 409, again.text);
        assert.equal(again.json.code, 'SHIFT_ALREADY_OPEN');
        assert.equal(again.json.details.shiftId, cur.json.shift.id);
        return;
      }
      const id = uuidv7();
      const open = await call('POST', '/shifts/open', { auth, body: { id } });
      assert.equal(open.status, 201, open.text);
      assert.equal(open.json.id, id);
      assert.equal(open.json.status, 'open');
      assert.equal(open.json.openingFloat, c.defaultFloat);
      assert.equal(open.json.openedBy, c.user);
      const resend = await call('POST', '/shifts/open', { auth, body: { id } });
      assert.equal(resend.status, 200, resend.text);
      assert.equal(resend.json.openedAt, open.json.openedAt);
    });

    test('BP-04/CORE_POS-003 · order tunai: total = angka acuan, kembalian, nota berurutan', async (t) => {
      if (guard(t, c.token)) return;
      const auth = await bearer(T[c.token], c.user, c.pin);
      const shift = await ensureShift(auth);
      const a = await order(auth, c.cart(c.tendered));
      assert.equal(a.status, 201, a.text);
      const o = a.json.order;
      for (const [k, v] of Object.entries(c.expect))
        assert.equal(o.totals[k], v, `totals.${k}: ${a.text}`);
      assert.equal(o.payment.amount, c.expect.grandTotal);
      assert.equal(o.payment.tendered, c.tendered);
      assert.equal(o.payment.change, c.change);
      assert.equal(o.status, 'paid');
      assert.equal(o.businessDate, shift.businessDate, 'tanggal usaha order ≠ shift');
      assert.match(o.receiptNo, RECEIPT_NO);
      assert.ok(o.receiptNo.startsWith(c.receiptPrefix), o.receiptNo);
      assert.equal(Number(o.receiptNo.split('-').at(-1)), o.receiptSeq);
      const b = await order(auth, c.cart(c.tendered));
      assert.equal(b.status, 201, b.text);
      assert.equal(
        b.json.order.receiptSeq,
        o.receiptSeq + 1,
        'nomor nota harus berurutan per perangkat',
      );
    });

    test('CORE_POS-003 · uang pas → kembali 0; uang kurang 1 rupiah → 422 INSUFFICIENT_TENDER {payable}', async (t) => {
      if (guard(t, c.token)) return;
      const auth = await bearer(T[c.token], c.user, c.pin);
      await ensureShift(auth);
      const exact = await order(auth, c.cart(c.expect.grandTotal));
      assert.equal(exact.status, 201, exact.text);
      assert.equal(exact.json.order.payment.change, 0);
      const short = await order(auth, c.cart(c.expect.grandTotal - 1));
      assert.equal(short.status, 422, short.text);
      assert.equal(short.json.code, 'INSUFFICIENT_TENDER');
      assert.equal(Number(short.json.details?.payable), c.expect.grandTotal);
    });
  });
}

describe('SIT-00 · KOTA·KMG·K1 (owner Rina, setelan default)', () => {
  test('owner lintas outlet: login PIN di KMG, kas awal 0, C-2 77.000 uang pas → kembali 0', async (t) => {
    if (guard(t, 'kotaKmg')) return;
    const staff = await call('GET', '/pos/staff', { auth: `Device ${T.kotaKmg}` });
    assert.equal(staff.status, 200, staff.text);
    assert.equal(staff.json.outlet.code, 'KMG');
    const auth = await bearer(T.kotaKmg, ID.rina, PIN.rina);
    const cur = await call('GET', '/shifts/current', { auth });
    assert.equal(cur.json.defaultOpeningFloat, 0, cur.text);
    await ensureShift(auth);
    const r = await order(auth, cartA(77000));
    assert.equal(r.status, 201, r.text);
    const o = r.json.order;
    assert.deepEqual(
      [o.totals.net, o.totals.serviceCharge, o.totals.tax, o.totals.rounding, o.totals.grandTotal],
      [70000, 0, 7000, 0, 77000],
    );
    assert.equal(o.payment.change, 0);
    assert.ok(o.receiptNo.startsWith('KMG-K1-'), o.receiptNo);
  });
});

describe('SIT-00 · urutan alur (negatif)', () => {
  test('order tanpa shift open di perangkat lain → 409 NO_OPEN_SHIFT (bukan 500)', async (t) => {
    if (guard(t, 'kotaK2')) return;
    const auth = await bearer(T.kotaK2, ID.sari, PIN.sari);
    const cur = await call('GET', '/shifts/current', { auth });
    if (cur.json?.shift)
      return t.skip('K2 sudah punya shift open (jalan ulang); jalankan di DB segar');
    const r = await order(auth, cartA(100000));
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.code, 'NO_OPEN_SHIFT');
  });

  test('staf outlet lain (Joko KMG) di perangkat SNP → 403 USER_NOT_IN_OUTLET', async (t) => {
    if (guard(t, 'kota')) return;
    const r = await pinLogin(T.kota, ID.joko, PIN.joko);
    assert.ok([403, 423].includes(r.status), r.text); // 423 bila Joko sedang terkunci oleh uji lockout
    if (r.status === 403) assert.equal(r.json.code, 'USER_NOT_IN_OUTLET');
    assert.equal(r.json?.accessToken, undefined);
  });
});
