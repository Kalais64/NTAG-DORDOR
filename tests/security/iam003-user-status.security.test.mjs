// CORE_IAM-003 · token staf nonaktif di SEMUA endpoint Bearer + balapan penonaktifan vs request yang sedang berjalan
// (order POS & refresh PLATFORM-005), terhadap API yang BERJALAN + DB uji lokal (fixture SQL, pola story AC1).
// Env: `./lib/e1-client.mjs` (API, token perangkat) + `./lib/pg-admin.mjs` (E2E_DB_URL, E2E_PSQL). Kosong → skip dinamis.
// Jalankan berurutan bersama file lain: `node --test --test-concurrency=1 tests/security/ tests/sit/`.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import {
  ID,
  PIN,
  T,
  call,
  cartA,
  ensureShift,
  guard,
  order,
  pinLogin,
  setupApiProbe,
  uuidv7,
} from './lib/e1-client.mjs';
import { DB, holdLock, lit, q, q1, sha256, waitAppBlocked } from './lib/pg-admin.mjs';

setupApiProbe(['kota']);

const GENERIC_401 = { code: 'UNAUTHENTICATED', message: 'Sesi tidak sah atau kedaluwarsa' };
const setStatus = (userId, status) =>
  q(`update iam."user" set status = ${lit(status)}, updated_at = now() where id = ${lit(userId)}`);
const dbGuard = (t, ...tokens) => {
  if (guard(t, ...tokens)) return true;
  if (!DB) return (t.skip('E2E_DB_URL kosong (fixture SQL staf nonaktif)'), true);
  return false;
};
const familyStatuses = (refreshToken) =>
  q(
    `select s.status from iam.auth_session s where s.family_id = (select family_id from iam.auth_session
       where refresh_token_hash = ${lit(sha256(refreshToken))}) order by s.created_at`,
  ).map((r) => r[0]);
const orderCount = () =>
  Number(q1(`select count(*) from pos."order" where tenant_id = ${lit(ID.tenantA)}`));
const idemRow = (key) =>
  q(`select status, response_status from platform.idempotency_record where key = ${lit(key)}`)[0];

async function loginSari(device = T.kota) {
  const r = await pinLogin(device, ID.sari, PIN.sari);
  assert.equal(r.status, 200, r.text);
  return { auth: `Bearer ${r.json.accessToken}`, refresh: r.json.refreshToken };
}

after(() => {
  if (DB) setStatus(ID.sari, 'active'); // pulihkan fixture apa pun hasil test
});

describe('CORE_IAM-003 · staf nonaktif ditolak di semua endpoint Bearer', () => {
  test('token Sari lama → 401 seragam di 5 endpoint Bearer; tanpa efek data; refresh mencabut family + audit', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const { auth, refresh } = await loginSari();
    await ensureShift(auth);
    const auditBefore = Number(
      q1(`select count(*) from platform.audit_log where action = 'auth.session_revoked'`),
    );
    const failedBefore = q1(`select pin_failed_count from iam."user" where id = ${lit(ID.sari)}`);
    setStatus(ID.sari, 'disabled');
    try {
      const ordersBefore = orderCount();
      const key = uuidv7();
      const res = [
        await call('GET', '/pos/staff', { auth }),
        await call('GET', '/pos/catalog', { auth }),
        await call('GET', '/shifts/current', { auth }),
        await call('POST', '/shifts/open', { auth, body: { id: uuidv7(), openingFloat: 1 } }),
        await order(auth, cartA(100000), key),
      ];
      for (const r of res) {
        assert.equal(r.status, 401, r.text);
        assert.deepEqual(r.json, GENERIC_401, 'respons 401 seragam (alasan hanya di log)');
      }
      assert.equal(orderCount(), ordersBefore, 'tidak ada order baru');
      assert.equal(idemRow(key), undefined, 'Idempotency-Key tidak diklaim');

      // Jalur token perangkat: daftar staf tanpa Sari; login PIN Sari 401 tanpa menghitung percobaan.
      const staff = await call('GET', '/pos/staff', { auth: `Device ${T.kota}` });
      assert.equal(staff.status, 200, staff.text);
      assert.ok(!staff.text.includes(ID.sari), 'Sari tidak tampil di daftar staf');
      const pin = await pinLogin(T.kota, ID.sari, PIN.sari);
      assert.equal(pin.status, 401, pin.text);
      assert.equal(pin.json.code, 'INVALID_CREDENTIALS');
      assert.equal(
        q1(`select pin_failed_count from iam."user" where id = ${lit(ID.sari)}`),
        failedBefore,
      );

      // Refresh staf nonaktif → 401 seragam, family revoked + 1 audit `auth.session_revoked`.
      const rf = await call('POST', '/auth/refresh', {
        auth: `Device ${T.kota}`,
        body: { refreshToken: refresh },
      });
      assert.equal(rf.status, 401, rf.text);
      assert.deepEqual(rf.json, GENERIC_401);
      assert.deepEqual([...new Set(familyStatuses(refresh))], ['revoked']);
      assert.equal(
        Number(q1(`select count(*) from platform.audit_log where action = 'auth.session_revoked'`)),
        auditBefore + 1,
      );
    } finally {
      setStatus(ID.sari, 'active');
    }
    // Aktif lagi: access token lama berlaku (diterima story, ≤15 mnt) tetapi family yang dicabut TIDAK hidup lagi.
    assert.equal((await call('GET', '/pos/catalog', { auth })).status, 200);
    const again = await call('POST', '/auth/refresh', {
      auth: `Device ${T.kota}`,
      body: { refreshToken: refresh },
    });
    assert.equal(again.status, 401, again.text);
  });
});

describe('CORE_IAM-003 · balapan penonaktifan vs request yang sedang berjalan', () => {
  test('order POS yang sudah lolos AuthGuard saat staf dinonaktifkan: atomik (semua/tidak sama sekali); request berikutnya 401', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const { auth } = await loginSari();
    await ensureShift(auth);
    const before = orderCount();
    const key = uuidv7();
    // Bekukan transaksi order SETELAH AuthGuard (cek status sudah lewat) di INSERT pos.order.
    const lock = await holdLock('LOCK TABLE pos."order" IN EXCLUSIVE MODE');
    let pending;
    try {
      pending = order(auth, cartA(100000), key);
      await waitAppBlocked(1);
      setStatus(ID.sari, 'disabled'); // ter-commit selagi order masih di tengah transaksinya
    } finally {
      await lock.release();
    }
    try {
      const r = await pending;
      t.diagnostic(`hasil order yang sedang berjalan: HTTP ${String(r.status)}`);
      if (r.status === 201) {
        assert.equal(orderCount(), before + 1, 'order ter-commit utuh');
        assert.deepEqual(idemRow(key), ['completed', '201']);
      } else {
        assert.equal(r.status, 401, r.text);
        assert.equal(orderCount(), before, 'ditolak tanpa sisa');
        assert.equal(idemRow(key), undefined);
      }
      // Request berikutnya (termasuk kirim ulang kunci yang sama → respons tersimpan) wajib 401.
      const replay = await order(auth, cartA(100000), key);
      assert.equal(replay.status, 401, `replay oleh staf nonaktif: ${replay.text}`);
      assert.equal((await call('GET', '/shifts/current', { auth })).status, 401);
      assert.equal(orderCount(), r.status === 201 ? before + 1 : before);
    } finally {
      setStatus(ID.sari, 'active');
    }
  });

  test('refresh yang sedang berjalan saat staf dinonaktifkan: token hasilnya tidak bisa dipakai, family berakhir revoked', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const { refresh } = await loginSari();
    // Bekukan refresh di UPDATE rotasi (cek UserStatusPort di transaksi refresh sudah lewat).
    const lock = await holdLock(
      `select 1 from iam.auth_session where refresh_token_hash = ${lit(sha256(refresh))} for update`,
    );
    let pending;
    try {
      pending = call('POST', '/auth/refresh', {
        auth: `Device ${T.kota}`,
        body: { refreshToken: refresh },
      });
      await waitAppBlocked(1);
      setStatus(ID.sari, 'disabled');
    } finally {
      await lock.release();
    }
    try {
      const r = await pending;
      t.diagnostic(`hasil refresh yang sedang berjalan: HTTP ${String(r.status)}`);
      if (r.status === 200) {
        // Access token hasil balapan ditolak pada pemakaian pertama; refresh token-nya memicu pencabutan family.
        const use = await call('GET', '/pos/catalog', { auth: `Bearer ${r.json.accessToken}` });
        assert.equal(use.status, 401, use.text);
        const next = await call('POST', '/auth/refresh', {
          auth: `Device ${T.kota}`,
          body: { refreshToken: r.json.refreshToken },
        });
        assert.equal(next.status, 401, next.text);
      } else {
        assert.equal(r.status, 401, r.text);
      }
      assert.deepEqual([...new Set(familyStatuses(refresh))], ['revoked']);
    } finally {
      setStatus(ID.sari, 'active');
    }
  });
});
