// CORE_IAM-002 · uji keamanan PIN kasir (blokir gagal beruntun, throttle perangkat, buka kunci iam.pin.unlock,
// kebocoran respons & timing, sesi lama pasca-blokir, RLS, & kebocoran rahasia) terhadap API BERJALAN + DB uji lokal.
// Catatan: hierarki peran buka kunci & entity_id audit throttle masih menunggu PR #63 (belum di chore/ai-team-planning).
//
// Env: `./lib/e1-client.mjs` (SEDUHIN_API_URL / E2E_API_URL, E2E_DEVICE_TOKEN_*)
//      `./lib/pg-admin.mjs` (E2E_DB_URL, E2E_APP_DB_URL, E2E_PSQL), opsional `E2E_API_LOG`.
// Jalankan berurutan bersama suite lain: `node --test --test-concurrency=1 tests/security/`.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomInt, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, beforeEach, describe, test } from 'node:test';

import { boSession, createAccount } from './lib/bo-fixture.mjs';
import {
  ID,
  PIN,
  T,
  assertApiError,
  b64url,
  call,
  guard,
  jwtParts,
  pinLogin,
  setupApiProbe,
  uuidv7,
} from './lib/e1-client.mjs';
import { APP_DB, DB, lit, q, q1, qErr } from './lib/pg-admin.mjs';

const argon2 = createRequire(new URL('../../apps/api/package.json', import.meta.url))('argon2');

setupApiProbe(['kota', 'kotaK2', 'kotaKmg', 'sinar']);

// ID perangkat seed E1 (`packages/contracts/src/fixtures/e1.ts`, E1_IDS.device).
const v7 = (s) => `01a22ee6-b000-7000-8000-${s.padStart(12, '0')}`;
const DEV = {
  aSnpK1: v7('a1d001'),
  aSnpK2: v7('a1d002'),
  bSnpK1: v7('b1d001'),
};
const PIN_ANDI = '900002';
const WRONG_PIN = '000000';
const SEED_USERS = [ID.rina, ID.sari, ID.bima, ID.joko, ID.andi, ID.dewi];

const createdUserIds = [];
const createdAccountIds = [];
const issuedSecrets = new Set();

const dbGuard = (t, ...tokens) => {
  if (guard(t, ...tokens)) return true;
  if (!DB) return (t.skip('E2E_DB_URL kosong (fixture SQL CORE_IAM-002)'), true);
  return false;
};

const pinRow = (userId) => {
  const row = q(
    `select pin_failed_count, pin_consecutive_failures,
            coalesce(pin_locked_until::text, ''), coalesce(pin_blocked_at::text, '')
       from iam."user" where id = ${lit(userId)}`,
  )[0];
  if (!row) return undefined;
  return {
    failed: Number(row[0]),
    consecutive: Number(row[1]),
    lockedUntil: row[2] || null,
    blockedAt: row[3] || null,
  };
};

const resetPinState = () => {
  if (!DB) return;
  const ids = [...SEED_USERS, ...createdUserIds].map(lit).join(',');
  q(
    `update iam."user"
        set pin_failed_count = 0, pin_locked_until = null,
            pin_consecutive_failures = 0, pin_blocked_at = null, status = 'active'
      where id in (${ids})`,
  );
  q('delete from iam.pin_device_throttle');
};

const countAudit = (action, entityId) =>
  Number(
    q1(
      `select count(*) from platform.audit_log
        where action = ${lit(action)} and lower(entity_id) = lower(${lit(entityId)})`,
    ),
  );

const lastAudit = (action, entityId) =>
  q(
    `select coalesce(actor_user_id::text, ''), coalesce(actor_device_id::text, ''),
            coalesce(outlet_id::text, ''), coalesce(reason, ''),
            coalesce(before::text, ''), coalesce(after::text, ''), entity_id
       from platform.audit_log
      where action = ${lit(action)} and lower(entity_id) = lower(${lit(entityId)})
      order by occurred_at desc, id desc limit 1`,
  )[0];

const pinCall = (deviceToken, userId, pin, headers = {}) =>
  call('POST', '/auth/pin', { auth: `Device ${deviceToken}`, body: { userId, pin }, headers });

const unlockCall = (auth, userId, body = { reason: 'Kasir lupa PIN' }, headers = {}) =>
  call('POST', `/iam/users/${userId}/pin-unlock`, { auth, body, headers });

async function loginBearer(deviceToken, userId, pin) {
  const r = await pinLogin(deviceToken, userId, pin);
  assert.equal(r.status, 200, `login PIN gagal: ${r.text}`);
  issuedSecrets.add(r.json.accessToken);
  issuedSecrets.add(r.json.refreshToken);
  return {
    auth: `Bearer ${r.json.accessToken}`,
    accessToken: r.json.accessToken,
    refreshToken: r.json.refreshToken,
  };
}

/** Staf uji sementara di tenant A (`roleCode` sistem) dengan PIN acak atau tanpa PIN (`pin: null`). */
async function createTempStaff({
  tenantId = ID.tenantA,
  outletId = ID.outletA,
  roleCode = 'kasir',
  pin,
} = {}) {
  const id = uuidv7();
  const actualPin = pin === null ? null : (pin ?? String(randomInt(100000, 999999)));
  const pinHash =
    actualPin === null ? null : await argon2.hash(actualPin, { type: argon2.argon2id });
  const name = `QA ${id.slice(-6)}`;
  q(
    `insert into iam."user" (id, tenant_id, display_name, pin_hash, status)
     values (${lit(id)}, ${lit(tenantId)}, ${lit(name)}, ${pinHash === null ? 'null' : lit(pinHash)}, 'active')`,
  );
  q(
    `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
     select ${lit(uuidv7())}::uuid, ${lit(tenantId)}::uuid, ${lit(id)}::uuid, r.id,
            ${outletId === null ? 'null::uuid' : `${lit(outletId)}::uuid`}
       from iam.role r where r.tenant_id = ${lit(tenantId)} and r.code = ${lit(roleCode)} and r.is_system`,
  );
  createdUserIds.push(id);
  if (actualPin) issuedSecrets.add(actualPin);
  return { id, name, pin: actualPin, pinHash };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const spoofIp = (i) => ({
  'x-forwarded-for': `203.0.113.${String(10 + (i % 200))}`,
  'x-real-ip': `198.51.100.${String(10 + (i % 200))}`,
  forwarded: `for=192.0.2.${String(10 + (i % 200))}`,
  'cf-connecting-ip': `203.0.113.${String(20 + (i % 200))}`,
});

const mixCaseUuid = (u, i) =>
  i % 3 === 0
    ? u.toLowerCase()
    : i % 3 === 1
      ? u.toUpperCase()
      : u.slice(0, 18).toUpperCase() + u.slice(18);

beforeEach(() => {
  resetPinState();
});

after(() => {
  if (!DB) return;
  resetPinState();
  // Pastikan izin bawaan `iam.pin.unlock` pada peran manager pulih bila test sempat mencabutnya.
  q(
    `insert into iam.role_permission (id, tenant_id, role_id, permission)
     select ${lit(uuidv7())}::uuid, r.tenant_id, r.id, 'iam.pin.unlock'
       from iam.role r where r.tenant_id = ${lit(ID.tenantA)} and r.code = 'manager'
     on conflict (tenant_id, role_id, permission) do nothing`,
  );
  if (createdUserIds.length) {
    const ids = createdUserIds.map(lit).join(',');
    q(`delete from iam.auth_session where user_id in (${ids})`);
    q(`delete from iam.user_outlet_role where user_id in (${ids})`);
    q(`delete from iam."user" where id in (${ids})`);
  }
  if (createdAccountIds.length) {
    const aids = createdAccountIds.map(lit).join(',');
    q(`delete from iam.auth_session where account_id in (${aids})`);
    q(`delete from platform.account_login_grant where account_id in (${aids})`);
    q(`delete from platform.user_tenant_membership where account_id in (${aids})`);
    q(`delete from platform.account where id in (${aids})`);
  }
});

describe('CORE_IAM-002 · brute force PIN, blokir beruntun, throttle perangkat, & anti-bypass', () => {
  test('ganti perangkat (K1↔K2), spoof header IP, & huruf besar-kecil userId tidak melewati kunci/blokir; login staf lain tidak mencuci hitungan', async (t) => {
    if (dbGuard(t, 'kota', 'kotaK2')) return;
    const blockedBefore = countAudit('auth.pin_blocked', ID.sari);
    const devs = [T.kota, T.kotaK2];

    // 4 gagal pertama bergantian K1/K2 + IP palsu + variasi kapitalisasi UUID → attemptsLeft 4, 3, 2, 1.
    const left1 = [];
    for (let i = 0; i < 4; i++) {
      const r = await pinCall(devs[i % 2], mixCaseUuid(ID.sari, i), WRONG_PIN, spoofIp(i));
      assertApiError(r, 401, 'INVALID_CREDENTIALS');
      left1.push(r.json.details.attemptsLeft);
    }
    assert.deepEqual(left1, [4, 3, 2, 1]);

    // Percobaan ke-5 (di perangkat lain) → 423 PIN_LOCKED; pin_consecutive_failures = 5.
    const fifth = await pinCall(T.kotaK2, ID.sari.toUpperCase(), WRONG_PIN, spoofIp(5));
    assertApiError(fifth, 423, 'PIN_LOCKED');
    assert.ok(fifth.json.details?.lockedUntil, 'lockedUntil wajib ada');
    assert.equal(pinRow(ID.sari).consecutive, 5);

    // Saat terkunci: PIN BENAR di K1 maupun K2 (ganti perangkat + spoof IP) tetap 423 PIN_LOCKED; /pos/staff = locked.
    for (const [idx, d] of devs.entries()) {
      const r = await pinCall(d, ID.sari, PIN.sari, spoofIp(10 + idx));
      assertApiError(r, 423, 'PIN_LOCKED');
    }
    const staffLocked = await call('GET', '/pos/staff', { auth: `Device ${T.kota}` });
    assert.equal(staffLocked.status, 200, staffLocked.text);
    const sariLocked = staffLocked.json.staff.find((s) => s.id === ID.sari);
    assert.equal(sariLocked?.pinStatus, 'locked');
    assert.ok(sariLocked?.lockedUntil);

    // Lewatkan kunci sementara (fixture SQL): pin_consecutive_failures tetap 5 (tidak direset kunci sementara).
    q(
      `update iam."user" set pin_locked_until = now() - interval '1 second' where id = ${lit(ID.sari)}`,
    );

    // Login sukses staf lain (Bima) TIDAK boleh "mencuci" hitungan gagal beruntun milik Sari.
    await loginBearer(T.kota, ID.bima, PIN.bima);
    assert.equal(pinRow(ID.sari).consecutive, 5);

    // 4 gagal lagi bergantian K2/K1 → attemptsLeft 4, 3, 2, 1; ke-10 → 423 PIN_BLOCKED + tepat 1 audit.
    const left2 = [];
    for (let i = 0; i < 4; i++) {
      const r = await pinCall(
        devs[(i + 1) % 2],
        mixCaseUuid(ID.sari, i + 1),
        WRONG_PIN,
        spoofIp(20 + i),
      );
      assertApiError(r, 401, 'INVALID_CREDENTIALS');
      left2.push(r.json.details.attemptsLeft);
    }
    assert.deepEqual(left2, [4, 3, 2, 1]);

    const tenth = await pinCall(T.kota, ID.sari, WRONG_PIN, spoofIp(29));
    assertApiError(tenth, 423, 'PIN_BLOCKED');
    assert.equal(tenth.json.details, undefined, 'PIN_BLOCKED tidak punya details');
    assert.equal(pinRow(ID.sari).consecutive, 10);
    assert.ok(pinRow(ID.sari).blockedAt, 'pin_blocked_at wajib terisi');
    assert.equal(countAudit('auth.pin_blocked', ID.sari), blockedBefore + 1);

    // Saat diblokir: PIN BENAR Sari di K1 maupun K2 + spoof IP + uppercase tetap 423 PIN_BLOCKED; counter tak naik.
    for (const [idx, d] of devs.entries()) {
      const r = await pinCall(d, mixCaseUuid(ID.sari, idx), PIN.sari, spoofIp(30 + idx));
      assertApiError(r, 423, 'PIN_BLOCKED');
    }
    assert.equal(pinRow(ID.sari).consecutive, 10);

    const staffBlocked = await call('GET', '/pos/staff', { auth: `Device ${T.kotaK2}` });
    assert.equal(staffBlocked.status, 200, staffBlocked.text);
    const sariBlocked = staffBlocked.json.staff.find((s) => s.id === ID.sari);
    assert.deepEqual(sariBlocked, { id: ID.sari, displayName: 'Sari', pinStatus: 'blocked' });

    // Login sukses Sari sendiri setelah 7 gagal (sebelum blokir) mereset kedua counter ke 0.
    resetPinState();
    q(
      `update iam."user" set pin_failed_count = 2, pin_consecutive_failures = 7 where id = ${lit(ID.sari)}`,
    );
    await loginBearer(T.kota, ID.sari, PIN.sari);
    assert.deepEqual(pinRow(ID.sari), {
      failed: 0,
      consecutive: 0,
      lockedUntil: null,
      blockedAt: null,
    });
  });

  test('balapan 10 percobaan salah paralel saat hitungan 8 → blokir tepat sekali & tepat 1 audit auth.pin_blocked', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const before = countAudit('auth.pin_blocked', ID.sari);
    q(
      `update iam."user" set pin_failed_count = 3, pin_consecutive_failures = 8 where id = ${lit(ID.sari)}`,
    );

    const res = await Promise.all(
      Array.from({ length: 10 }, (_, i) => pinCall(T.kota, ID.sari, WRONG_PIN, spoofIp(i))),
    );
    const codes = res.map((r) => `${String(r.status)} ${r.json?.code}`).sort();
    assert.deepEqual(codes, [
      '401 INVALID_CREDENTIALS',
      ...Array.from({ length: 9 }, () => '423 PIN_BLOCKED'),
    ]);
    assert.equal(pinRow(ID.sari).consecutive, 10);
    assert.equal(countAudit('auth.pin_blocked', ID.sari), before + 1);
  });

  test('throttle per perangkat (20 gagal lintas staf/acak/tenant lain + spoof IP) → 429 + Retry-After; K2 tetap normal; paralel 1 audit', async (t) => {
    if (dbGuard(t, 'kota', 'kotaK2')) return;
    const auditBefore = Number(
      q1(
        `select count(*) from platform.audit_log
          where action = 'auth.pin_device_throttled' and actor_device_id = ${lit(DEV.aSnpK1)}`,
      ),
    );

    // 20 gagal di K1: campur Sari (4), Bima (4), Dewi tenant B (4), UUID acak (8) dengan IP palsu berbeda-beda.
    const targets = [
      ...Array.from({ length: 4 }, () => ID.sari),
      ...Array.from({ length: 4 }, () => ID.bima),
      ...Array.from({ length: 4 }, () => ID.dewi),
      ...Array.from({ length: 8 }, () => uuidv7()),
    ];
    for (let i = 0; i < targets.length; i++) {
      const r = await pinCall(T.kota, targets[i], WRONG_PIN, spoofIp(50 + i));
      assertApiError(r, 401, 'INVALID_CREDENTIALS');
    }
    const sariBefore = pinRow(ID.sari);

    // Percobaan ke-21 di K1: PIN BENAR Rina maupun salah Sari + spoof IP → 429 RATE_LIMITED + Retry-After; counter tetap.
    for (const [idx, [uid, p]] of [
      [ID.rina, PIN.rina],
      [ID.sari, WRONG_PIN],
    ].entries()) {
      const r = await pinCall(T.kota, uid, p, spoofIp(90 + idx));
      assertApiError(r, 429, 'RATE_LIMITED');
      assert.ok(r.json.details?.retryAt, 'details.retryAt wajib ada');
      const retryAfter = Number(r.headers.get('retry-after'));
      assert.ok(
        Number.isInteger(retryAfter) && retryAfter > 0,
        `Retry-After tidak sah: ${r.headers.get('retry-after')}`,
      );
    }
    assert.deepEqual(
      pinRow(ID.sari),
      sariBefore,
      'throttle 429 tidak boleh menghitung percobaan user',
    );
    assert.equal(
      Number(
        q1(
          `select count(*) from platform.audit_log
            where action = 'auth.pin_device_throttled' and actor_device_id = ${lit(DEV.aSnpK1)}`,
        ),
      ),
      auditBefore + 1,
    );

    // Perangkat K2 di outlet yang sama tidak ikut ter-throttle.
    const k2Ok = await pinLogin(T.kotaK2, ID.rina, PIN.rina);
    assert.equal(k2Ok.status, 200, k2Ok.text);
    issuedSecrets.add(k2Ok.json.accessToken);
    issuedSecrets.add(k2Ok.json.refreshToken);

    // Balapan paralel mendekati batas throttle (dari failed_count = 15 → 10 paralel) → tepat 1 audit baru, berikutnya 429.
    q('delete from iam.pin_device_throttle');
    q(
      `insert into iam.pin_device_throttle (id, tenant_id, outlet_id, device_id, window_started_at, failed_count)
       values (${lit(uuidv7())}, ${lit(ID.tenantA)}, ${lit(ID.outletA)}, ${lit(DEV.aSnpK1)}, now(), 15)`,
    );
    const raceBefore = Number(
      q1(
        `select count(*) from platform.audit_log
          where action = 'auth.pin_device_throttled' and actor_device_id = ${lit(DEV.aSnpK1)}`,
      ),
    );
    const race = await Promise.all(
      Array.from({ length: 10 }, (_, i) => pinCall(T.kota, uuidv7(), WRONG_PIN, spoofIp(120 + i))),
    );
    assert.ok(
      race.every((r) => r.status === 401 || r.status === 429),
      `hasil paralel tak terduga: ${race.map((r) => r.status).join(',')}`,
    );
    assert.equal(
      Number(
        q1(
          `select count(*) from platform.audit_log
            where action = 'auth.pin_device_throttled' and actor_device_id = ${lit(DEV.aSnpK1)}`,
        ),
      ),
      raceBefore + 1,
    );
    assertApiError(await pinLogin(T.kota, ID.rina, PIN.rina), 429, 'RATE_LIMITED');
  });

  test('[QA-I002-03] throttle perangkat wajib aktif bila failed_count sudah >= auth.pin_device_max_failures tanpa blocked_until', async (t) => {
    if (dbGuard(t, 'kota')) return;
    // Mensimulasikan batas `auth.pin_device_max_failures` diturunkan di tengah jendela aktif (failed_count sudah = batas).
    q(
      `insert into iam.pin_device_throttle (id, tenant_id, outlet_id, device_id, window_started_at, failed_count, blocked_until)
       values (${lit(uuidv7())}, ${lit(ID.tenantA)}, ${lit(ID.outletA)}, ${lit(DEV.aSnpK1)},
               now() - interval '1 minute', 20, null)`,
    );
    const fail = await pinLogin(T.kota, ID.sari, WRONG_PIN);
    assertApiError(fail, 401, 'INVALID_CREDENTIALS');
    const next = await pinLogin(T.kota, ID.rina, PIN.rina);
    assertApiError(next, 429, 'RATE_LIMITED');
  });

  test('input strict & token perangkat rusak/revoked/skema salah ditolak tanpa mengubah counter PIN atau throttle', async (t) => {
    if (dbGuard(t, 'kota', 'sinarK9')) return;
    const { auth: sariBearer } = await loginBearer(T.kota, ID.sari, PIN.sari);

    // Body strict / format salah → 400 VALIDATION.
    const badBodies = [
      { userId: ID.sari, pin: PIN.sari, tenantId: ID.tenantB },
      { userId: ID.sari, pin: PIN.sari, outletId: ID.outletAKmg },
      { userId: ID.sari, pin: '11111' },
      { userId: ID.sari, pin: '1111111' },
      { userId: ID.sari, pin: '11111a' },
      { userId: ID.sari, pin: 111111 },
      { userId: 'bukan-uuid', pin: PIN.sari },
      '{json rusak',
    ];
    for (const body of badBodies) {
      const r = await call('POST', '/auth/pin', { auth: `Device ${T.kota}`, body });
      assertApiError(r, 400, 'VALIDATION');
    }

    // Perangkat revoked → 401 DEVICE_REVOKED; JWT alg:none & kunci penyerang → 401 DEVICE_INVALID; Bearer → 401.
    assertApiError(await pinLogin(T.sinarK9, ID.dewi, WRONG_PIN), 401, 'DEVICE_REVOKED');
    const [, claims] = jwtParts(T.kota);
    const algNone = `${b64url({ alg: 'none', kid: 'qa' })}.${b64url(claims)}.`;
    const attacker = generateKeyPairSync('ed25519').privateKey;
    const forgedInput = `${b64url({ alg: 'EdDSA', kid: 'qa' })}.${b64url(claims)}`;
    const forged = `${forgedInput}.${sign(null, Buffer.from(forgedInput), attacker).toString('base64url')}`;
    assertApiError(await pinLogin(algNone, ID.sari, WRONG_PIN), 401, 'DEVICE_INVALID');
    assertApiError(await pinLogin(forged, ID.sari, WRONG_PIN), 401, 'DEVICE_INVALID');
    assertApiError(
      await call('POST', '/auth/pin', {
        auth: sariBearer,
        body: { userId: ID.sari, pin: WRONG_PIN },
      }),
      401,
      'UNAUTHENTICATED',
    );

    assert.deepEqual(pinRow(ID.sari), {
      failed: 0,
      consecutive: 0,
      lockedUntil: null,
      blockedAt: null,
    });
    assert.equal(Number(q1('select count(*) from iam.pin_device_throttle')), 0);
  });
});

describe('CORE_IAM-002 · buka kunci PIN (iam.pin.unlock, isolasi tenant/outlet, self-unlock, audit, RLS)', () => {
  const blockUser = (id) =>
    q(
      `update iam."user"
          set pin_blocked_at = now(), pin_consecutive_failures = 10, pin_failed_count = 3
        where id = ${lit(id)}`,
    );

  test('otorisasi iam.pin.unlock (Owner & Manager boleh; Kasir/Barista/izin dicabut 403; Device/backoffice/disabled 401; audit & paralel)', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const mgr = await createTempStaff({ roleCode: 'manager' });
    const { auth: rinaAuth } = await loginBearer(T.kota, ID.rina, PIN.rina);
    const { auth: mgrAuth } = await loginBearer(T.kota, mgr.id, mgr.pin);
    const { auth: sariAuth } = await loginBearer(T.kota, ID.sari, PIN.sari);
    const { auth: bimaAuth } = await loginBearer(T.kota, ID.bima, PIN.bima);

    // 1. Kasir & Barista tanpa `iam.pin.unlock` ditolak 403 FORBIDDEN; target tetap diblokir, 0 audit.
    blockUser(ID.bima);
    const bimaAudit0 = countAudit('auth.pin_unlocked', ID.bima);
    assertApiError(await unlockCall(sariAuth, ID.bima), 403, 'FORBIDDEN');
    blockUser(ID.sari);
    assertApiError(await unlockCall(bimaAuth, ID.sari), 403, 'FORBIDDEN');
    assert.ok(pinRow(ID.bima).blockedAt);
    assert.ok(pinRow(ID.sari).blockedAt);
    assert.equal(countAudit('auth.pin_unlocked', ID.bima), bimaAudit0);

    // 2. Token Device & token backoffice Bearer (Owner backoffice) ditolak 401 UNAUTHENTICATED.
    assertApiError(await unlockCall(`Device ${T.kota}`, ID.sari), 401, 'UNAUTHENTICATED');
    const boAcc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'pin-unlock-kind' });
    createdAccountIds.push(boAcc.id);
    const bo = await boSession(boAcc);
    issuedSecrets.add(bo.accessToken);
    issuedSecrets.add(bo.refreshToken);
    assertApiError(await unlockCall(`Bearer ${bo.accessToken}`, ID.sari), 401, 'UNAUTHENTICATED');

    // 3. Manager membuka Sari (blocked) → 200, 4 kolom reset, audit `auth.pin_unlocked` lengkap; Sari login 200.
    const sariAudit0 = countAudit('auth.pin_unlocked', ID.sari);
    const okMgr = await unlockCall(mgrAuth, ID.sari, { reason: '  Salah ketik 10x  ' });
    assert.equal(okMgr.status, 200, okMgr.text);
    assert.deepEqual(okMgr.json, { userId: ID.sari, pinStatus: 'normal' });
    assert.deepEqual(pinRow(ID.sari), {
      failed: 0,
      consecutive: 0,
      lockedUntil: null,
      blockedAt: null,
    });
    assert.equal(countAudit('auth.pin_unlocked', ID.sari), sariAudit0 + 1);
    const [actor, devId, outletId, reason, beforeJson, afterJson] = lastAudit(
      'auth.pin_unlocked',
      ID.sari,
    );
    assert.equal(actor, mgr.id);
    assert.equal(devId, DEV.aSnpK1);
    assert.equal(outletId, ID.outletA);
    assert.equal(reason, 'Salah ketik 10x');
    assert.equal(JSON.parse(beforeJson).pinStatus, 'blocked');
    assert.equal(JSON.parse(afterJson).pinStatus, 'normal');
    await loginBearer(T.kota, ID.sari, PIN.sari);

    // 4. Kunci sementara (locked) juga bisa dibuka Owner → audit before.pinStatus = locked.
    q(
      `update iam."user"
          set pin_failed_count = 0, pin_consecutive_failures = 5, pin_locked_until = now() + interval '15 minutes'
        where id = ${lit(ID.sari)}`,
    );
    const okLocked = await unlockCall(rinaAuth, ID.sari, { reason: 'Buka kunci sementara' });
    assert.equal(okLocked.status, 200, okLocked.text);
    assert.equal(JSON.parse(lastAudit('auth.pin_unlocked', ID.sari)[4]).pinStatus, 'locked');

    // 5. Cabut izin `iam.pin.unlock` dari peran manager di runtime → token manager lama langsung 403 (tanpa cache).
    blockUser(ID.sari);
    q(
      `delete from iam.role_permission
        where tenant_id = ${lit(ID.tenantA)} and permission = 'iam.pin.unlock'
          and role_id = (select id from iam.role where tenant_id = ${lit(ID.tenantA)} and code = 'manager')`,
    );
    try {
      assertApiError(await unlockCall(mgrAuth, ID.sari), 403, 'FORBIDDEN');
      assert.ok(pinRow(ID.sari).blockedAt, 'target tetap diblokir setelah izin pembuka dicabut');
    } finally {
      q(
        `insert into iam.role_permission (id, tenant_id, role_id, permission)
         select ${lit(uuidv7())}::uuid, r.tenant_id, r.id, 'iam.pin.unlock'
           from iam.role r where r.tenant_id = ${lit(ID.tenantA)} and r.code = 'manager'
         on conflict (tenant_id, role_id, permission) do nothing`,
      );
    }

    // 6. Staf pembuka dinonaktifkan (`disabled`) → 401 UNAUTHENTICATED, target tetap diblokir.
    q(`update iam."user" set status = 'disabled' where id = ${lit(mgr.id)}`);
    try {
      assertApiError(await unlockCall(mgrAuth, ID.sari), 401, 'UNAUTHENTICATED');
      assert.ok(pinRow(ID.sari).blockedAt);
    } finally {
      q(`update iam."user" set status = 'active' where id = ${lit(mgr.id)}`);
    }

    // 7. Validasi alasan strict & path invalid.
    for (const bad of [
      {},
      { reason: 'ab' },
      { reason: '   ' },
      { reason: 'x'.repeat(201) },
      { reason: 'ok!', tenantId: ID.tenantB },
    ]) {
      assertApiError(await unlockCall(rinaAuth, ID.sari, bad), 400, 'VALIDATION');
    }
    assertApiError(await unlockCall(rinaAuth, 'bukan-uuid'), 404, 'NOT_FOUND');
    assertApiError(await unlockCall(rinaAuth, uuidv7()), 404, 'NOT_FOUND');

    // 8. 5× paralel pin-unlock pada target diblokir → FOR UPDATE memastikan tepat 1 audit (bukan 5).
    const parAudit0 = countAudit('auth.pin_unlocked', ID.sari);
    const parRes = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        unlockCall(rinaAuth, ID.sari, { reason: `paralel ${String(i)}` }),
      ),
    );
    for (const r of parRes) assert.equal(r.status, 200, r.text);
    assert.equal(countAudit('auth.pin_unlocked', ID.sari), parAudit0 + 1);

    // 9. Target normal (punya 1 gagal tanpa kunci/blokir) → 200 tanpa mengubah hitungan & tanpa audit.
    q(
      `update iam."user" set pin_failed_count = 1, pin_consecutive_failures = 1 where id = ${lit(ID.sari)}`,
    );
    const normAudit0 = countAudit('auth.pin_unlocked', ID.sari);
    const norm = await unlockCall(rinaAuth, ID.sari, { reason: 'cek normal' });
    assert.equal(norm.status, 200, norm.text);
    assert.equal(pinRow(ID.sari).failed, 1);
    assert.equal(countAudit('auth.pin_unlocked', ID.sari), normAudit0);
  });

  test('isolasi lintas tenant & lintas outlet pada buka kunci, login PIN, header palsu, dan RLS role app', async (t) => {
    if (dbGuard(t, 'kota', 'sinar')) return;
    blockUser(ID.joko);
    blockUser(ID.dewi);
    blockUser(ID.sari);

    const { auth: rinaAuth } = await loginBearer(T.kota, ID.rina, PIN.rina);
    const { auth: andiAuth } = await loginBearer(T.sinar, ID.andi, PIN_ANDI);

    // Lintas outlet dalam tenant A: Rina di A·SNP·K1 membuka Joko (A·KMG) → 403 USER_NOT_IN_OUTLET.
    const jokoAudit0 = countAudit('auth.pin_unlocked', ID.joko);
    assertApiError(
      await unlockCall(
        rinaAuth,
        ID.joko,
        { reason: 'coba lintas outlet' },
        { 'x-outlet-id': ID.outletAKmg },
      ),
      403,
      'USER_NOT_IN_OUTLET',
    );
    assert.ok(pinRow(ID.joko).blockedAt);
    assert.equal(countAudit('auth.pin_unlocked', ID.joko), jokoAudit0);

    // Lintas tenant: Rina (A) → Dewi (B) 404 NOT_FOUND; Andi (B) → Sari (A) 404 NOT_FOUND; header x-tenant-id diabaikan.
    const dewiAudit0 = countAudit('auth.pin_unlocked', ID.dewi);
    const sariAudit0 = countAudit('auth.pin_unlocked', ID.sari);
    assertApiError(
      await unlockCall(
        rinaAuth,
        ID.dewi,
        { reason: 'coba lintas tenant' },
        { 'x-tenant-id': ID.tenantB },
      ),
      404,
      'NOT_FOUND',
    );
    assertApiError(
      await unlockCall(
        andiAuth,
        ID.sari,
        { reason: 'coba lintas tenant' },
        { 'x-tenant-id': ID.tenantA },
      ),
      404,
      'NOT_FOUND',
    );
    assert.ok(pinRow(ID.dewi).blockedAt);
    assert.ok(pinRow(ID.sari).blockedAt);
    assert.equal(countAudit('auth.pin_unlocked', ID.dewi), dewiAudit0);
    assert.equal(countAudit('auth.pin_unlocked', ID.sari), sariAudit0);

    // Login PIN lintas tenant: userId Dewi (B) + PIN benar 111111 di perangkat A → 401; counter Dewi tetap, throttle hanya A.
    const dewiRowBefore = pinRow(ID.dewi);
    assertApiError(await pinLogin(T.kota, ID.dewi, PIN.dewi), 401, 'INVALID_CREDENTIALS');
    assert.deepEqual(pinRow(ID.dewi), dewiRowBefore);
    assert.equal(
      Number(
        q1(`select count(*) from iam.pin_device_throttle where tenant_id = ${lit(ID.tenantA)}`),
      ),
      1,
    );
    assert.equal(
      Number(
        q1(`select count(*) from iam.pin_device_throttle where tenant_id = ${lit(ID.tenantB)}`),
      ),
      0,
    );

    // RLS role `app` (NOBYPASSRLS) pada `iam.pin_device_throttle` & `iam.role_default_grant`.
    if (!APP_DB) {
      t.diagnostic('E2E_APP_DB_URL kosong — cek RLS langsung dilewati');
      return;
    }
    assertApiError(await pinLogin(T.sinar, ID.andi, WRONG_PIN), 401, 'INVALID_CREDENTIALS');
    // Tanpa konteks tenant → 0 baris di kedua tabel.
    assert.equal(q1('select count(*) from iam.pin_device_throttle', APP_DB), '0');
    assert.equal(q1('select count(*) from iam.role_default_grant', APP_DB), '0');
    // Konteks A hanya melihat tenant A; tidak melihat/sisip baris B; DELETE ditolak 42501.
    const seenThrottleA = q(
      `begin; do $$ begin perform set_config('app.tenant_id', ${lit(ID.tenantA)}, true); end $$;
       select distinct tenant_id from iam.pin_device_throttle; commit;`,
      APP_DB,
    ).map((r) => r[0]);
    assert.deepEqual(seenThrottleA, [ID.tenantA]);
    const insCrossThrottleErr = qErr(
      `begin; do $$ begin perform set_config('app.tenant_id', ${lit(ID.tenantA)}, true); end $$;
       insert into iam.pin_device_throttle (id, tenant_id, outlet_id, device_id, window_started_at, failed_count)
       values (${lit(uuidv7())}, ${lit(ID.tenantB)}, ${lit(ID.outletB)}, ${lit(uuidv7())}, now(), 1); rollback;`,
      APP_DB,
    );
    assert.match(insCrossThrottleErr ?? '', /row-level security|42501/i);
    const delThrottleErr = qErr(
      `begin; do $$ begin perform set_config('app.tenant_id', ${lit(ID.tenantA)}, true); end $$;
       delete from iam.pin_device_throttle; rollback;`,
      APP_DB,
    );
    assert.match(delThrottleErr ?? '', /permission denied|42501/i);
    // `iam.role_default_grant` append-only: UPDATE & DELETE ditolak untuk role `app`.
    const seenGrantsA = q(
      `begin; do $$ begin perform set_config('app.tenant_id', ${lit(ID.tenantA)}, true); end $$;
       select distinct tenant_id from iam.role_default_grant; commit;`,
      APP_DB,
    ).map((r) => r[0]);
    assert.deepEqual(seenGrantsA, [ID.tenantA]);
    for (const stmt of [
      `update iam.role_default_grant set permission = 'x'`,
      `delete from iam.role_default_grant`,
    ]) {
      const err = qErr(
        `begin; do $$ begin perform set_config('app.tenant_id', ${lit(ID.tenantA)}, true); end $$; ${stmt}; rollback;`,
        APP_DB,
      );
      assert.match(err ?? '', /permission denied|42501/i, `seharusnya ditolak: ${stmt}`);
    }
  });

  test('[QA-I002-01] buka kunci PIN diri sendiri wajib ditolak 403 FORBIDDEN untuk UUID lowercase maupun UPPERCASE', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const { auth: rinaAuth } = await loginBearer(T.kota, ID.rina, PIN.rina);
    blockUser(ID.rina);
    const auditBefore = countAudit('auth.pin_unlocked', ID.rina);

    // Lowercase ditolak 403 FORBIDDEN.
    assertApiError(
      await unlockCall(rinaAuth, ID.rina.toLowerCase(), { reason: 'self lower' }),
      403,
      'FORBIDDEN',
    );
    assert.ok(pinRow(ID.rina).blockedAt, 'Rina tetap diblokir sesudah percobaan lowercase');

    // UPPERCASE juga WAJIB ditolak 403 FORBIDDEN (tidak boleh membuka PIN sendiri maupun mencatat audit self-unlock).
    const upperRes = await unlockCall(rinaAuth, ID.rina.toUpperCase(), { reason: 'self upper' });
    assertApiError(upperRes, 403, 'FORBIDDEN');
    assert.ok(pinRow(ID.rina).blockedAt, 'Rina wajib tetap diblokir sesudah percobaan UPPERCASE');
    assert.equal(countAudit('auth.pin_unlocked', ID.rina), auditBefore);
  });
});

describe('CORE_IAM-002 · kebocoran respons, konsistensi timing, & staf non-PIN', () => {
  test('PIN hampir benar vs jauh konsisten (body & timing argon2id); cross-tenant vs unknown vs disabled byte-identik', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const disabled = await createTempStaff({ roleCode: 'kasir' });
    q(`update iam."user" set status = 'disabled' where id = ${lit(disabled.id)}`);
    const unknownId = uuidv7();

    const measure = async (userId, pin) => {
      const t0 = performance.now();
      const r = await pinLogin(T.kota, userId, pin);
      return { r, ms: performance.now() - t0 };
    };

    // 1. Cross-tenant (Dewi, PIN benar) vs unknown UUID vs disabled staff → status/body/content-type byte-identik.
    const probes = [
      await measure(ID.dewi, PIN.dewi),
      await measure(unknownId, PIN.sari),
      await measure(disabled.id, disabled.pin),
    ];
    for (const p of probes) {
      assertApiError(p.r, 401, 'INVALID_CREDENTIALS');
      assert.equal(
        p.r.text,
        probes[0].r.text,
        'body cross-tenant/unknown/disabled wajib byte-identik',
      );
    }

    // 2. Near-PIN (5/6 digit cocok: 111110) vs far-PIN (0/6 digit cocok: 999999) untuk Sari (111111): timing kasar konsisten.
    const samples = { nearPin: [], farPin: [], unknown: [], crossTenant: [] };
    const ROUNDS = 5;
    for (let i = 0; i < ROUNDS; i++) {
      // Reset hitungan Sari & throttle tiap ronde agar selalu di jalur argon2id yang sama.
      resetPinState();
      q(`update iam."user" set status = 'disabled' where id = ${lit(disabled.id)}`);
      const a = await measure(ID.sari, '111110');
      assertApiError(a.r, 401, 'INVALID_CREDENTIALS');
      samples.nearPin.push(a.ms);

      resetPinState();
      q(`update iam."user" set status = 'disabled' where id = ${lit(disabled.id)}`);
      const b = await measure(ID.sari, '999999');
      assertApiError(b.r, 401, 'INVALID_CREDENTIALS');
      assert.equal(
        b.r.text,
        a.r.text,
        'respons near-PIN & far-PIN wajib byte-identik pada hitungan sama',
      );
      samples.farPin.push(b.ms);

      const c = await measure(unknownId, '999999');
      samples.unknown.push(c.ms);
      const d = await measure(ID.dewi, PIN.dewi);
      samples.crossTenant.push(d.ms);
    }

    const med = Object.fromEntries(
      Object.entries(samples).map(([k, v]) => [k, Math.round(median(v) * 10) / 10]),
    );
    t.diagnostic(`median ms (${String(ROUNDS)}×): ${JSON.stringify(med)}`);

    // Argon2id (m=64 MiB, t=3, p=4) ≥10 ms; near-PIN dan far-PIN harus sebanding (rasio 0.4..2.5).
    assert.ok(
      med.nearPin >= 10 && med.farPin >= 10,
      `baseline argon2id terlalu cepat: ${JSON.stringify(med)}`,
    );
    const ratio = med.nearPin / med.farPin;
    assert.ok(
      ratio >= 0.4 && ratio <= 2.5,
      `selisih timing nearPin vs farPin terlalu lebar: ${JSON.stringify(med)}`,
    );
  });

  test('[QA-I002-02] staf aktif tanpa PIN (pin_hash NULL, tidak tampil di /pos/staff) tidak boleh bocor attemptsLeft/terkunci di POST /auth/pin', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const noPin = await createTempStaff({ roleCode: 'kasir', pin: null });

    const staff = await call('GET', '/pos/staff', { auth: `Device ${T.kota}` });
    assert.equal(staff.status, 200, staff.text);
    assert.ok(
      !staff.text.includes(noPin.id),
      'staf tanpa PIN tidak boleh tampil di GET /pos/staff',
    );

    const unknownRes = await pinLogin(T.kota, uuidv7(), WRONG_PIN);
    const noPinRes = await pinLogin(T.kota, noPin.id, WRONG_PIN);
    assertApiError(unknownRes, 401, 'INVALID_CREDENTIALS');
    assertApiError(noPinRes, 401, 'INVALID_CREDENTIALS');
    assert.equal(
      noPinRes.text,
      unknownRes.text,
      'staf non-PIN tidak boleh membocorkan keberadaan lewat attemptsLeft berbeda dari UUID tak dikenal',
    );
    assert.deepEqual(
      pinRow(noPin.id),
      { failed: 0, consecutive: 0, lockedUntil: null, blockedAt: null },
      'staf non-PIN tidak boleh menaikkan counter gagal PIN',
    );
  });
});

describe('CORE_IAM-002 · sesi kasir lama pasca-blokir PIN & audit kebocoran rahasia', () => {
  test('sesi kasir lama pasca PIN diblokir: login PIN baru ditolak 423; perilaku sesi lama sesuai cakupan CORE_IAM-002 tercatat', async (t) => {
    if (dbGuard(t, 'kota', 'kotaK2')) return;
    const { auth, refreshToken } = await loginBearer(T.kota, ID.sari, PIN.sari);

    // Blokir PIN Sari lewat K2 (10 gagal: 5 → kunci, lewatkan kunci, 5 → blokir) agar K1 tidak kena throttle.
    for (let i = 0; i < 5; i++) await pinLogin(T.kotaK2, ID.sari, WRONG_PIN);
    q(
      `update iam."user" set pin_locked_until = now() - interval '1 second' where id = ${lit(ID.sari)}`,
    );
    for (let i = 0; i < 5; i++) await pinLogin(T.kotaK2, ID.sari, WRONG_PIN);
    assert.ok(pinRow(ID.sari).blockedAt, 'Sari wajib berstatus blocked');

    // Login PIN baru Sari di K1 maupun K2 → 423 PIN_BLOCKED (tidak menerbitkan token baru).
    assertApiError(await pinLogin(T.kota, ID.sari, PIN.sari), 423, 'PIN_BLOCKED');
    assertApiError(await pinLogin(T.kotaK2, ID.sari, PIN.sari), 423, 'PIN_BLOCKED');

    // CORE_IAM-002 tidak mencabut `iam.auth_session` saat PIN diblokir (berbeda dari `status=disabled` CORE_IAM-003).
    // Verifikasi perilaku aktual & catat sebagai bukti laporan QA.
    const cat = await call('GET', '/pos/catalog', { auth });
    const ref = await call('POST', '/auth/refresh', {
      auth: `Device ${T.kota}`,
      body: { refreshToken },
    });
    t.diagnostic(
      `pasca-blokir PIN: accessToken lama HTTP ${String(cat.status)}, refreshToken lama HTTP ${String(ref.status)}`,
    );
    assert.equal(
      cat.status,
      200,
      'CORE_IAM-002 tidak mensyaratkan cabut accessToken saat PIN diblokir',
    );
    assert.equal(
      ref.status,
      200,
      'CORE_IAM-002 tidak mensyaratkan cabut refreshToken saat PIN diblokir',
    );
    issuedSecrets.add(ref.json.accessToken);
    issuedSecrets.add(ref.json.refreshToken);

    // Logout mencabut family refresh dengan benar.
    const out = await call('POST', '/auth/logout', {
      auth: `Device ${T.kota}`,
      body: { refreshToken: ref.json.refreshToken },
    });
    assert.equal(out.status, 204, out.text);
    assertApiError(
      await call('POST', '/auth/refresh', {
        auth: `Device ${T.kota}`,
        body: { refreshToken: ref.json.refreshToken },
      }),
      401,
      'UNAUTHENTICATED',
    );
  });

  test('nol kebocoran PIN mentah, pin_hash, accessToken, & refreshToken di tabel jejak DB dan log API', async (t) => {
    if (dbGuard(t, 'kota')) return;
    // Buat satu staf uji dengan PIN acak unik agar pencarian substring bebas false-positive.
    const probe = await createTempStaff({ roleCode: 'kasir' });
    await loginBearer(T.kota, probe.id, probe.pin);
    await pinLogin(T.kota, probe.id, WRONG_PIN);

    const sensitive = new Set([...issuedSecrets, probe.pin, probe.pinHash]);
    // Kumpulkan isi tabel jejak (audit_log, outbox_event, idempotency_record).
    const dbDump = [
      q(
        `select coalesce(before::text,'') || ' ' || coalesce(after::text,'') || ' ' || coalesce(reason,'') from platform.audit_log`,
      )
        .map((r) => r[0])
        .join('\n'),
      q(`select coalesce(payload::text,'') from platform.outbox_event`)
        .map((r) => r[0])
        .join('\n'),
      q(`select coalesce(response_body::text,'') from platform.idempotency_record`)
        .map((r) => r[0])
        .join('\n'),
    ].join('\n');

    for (const s of sensitive) {
      if (!s) continue;
      assert.ok(
        !dbDump.includes(s),
        `rahasia bocor di tabel jejak DB (panjang ${String(s.length)})`,
      );
    }
    assert.ok(!dbDump.includes('$argon2id$'), 'hash argon2id bocor di tabel jejak DB');

    if (process.env.E2E_API_LOG) {
      const log = readFileSync(process.env.E2E_API_LOG, 'utf8');
      for (const s of sensitive) {
        if (!s) continue;
        assert.ok(!log.includes(s), `rahasia bocor di log API (panjang ${String(s.length)})`);
      }
      assert.ok(!log.includes('$argon2id$'), 'hash argon2id bocor di log API');
    } else {
      t.diagnostic('E2E_API_LOG kosong — pemeriksaan log API dilewati');
    }
  });
});
