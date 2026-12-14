// CORE_IAM-007 (kelola staf backoffice /iam/staff*, PR #92 cd1e629 & PR #93 24171ab) ·
// Uji keamanan terhadap API BERJALAN (black-box) + bukti DB role `app` (NOBYPASSRLS).
//
// Cakupan:
//   1. Isolasi tenant (IDOR staffId/outletId lintas tenant, decoy header/query, lintas skema token).
//   2. Penyempitan outlet CORE_IAM-010 (any_outlet: daftar disaring, Manager SNP tak bisa ubah KMG/multi-outlet,
//      peran tanpa izin 403, cabut izin/ubah peran instan, Owner override Kasir).
//   3. Anti-eskalasi hak (BR-01-6 pangkat, custom role subset izin, SELF_CHANGE_FORBIDDEN lowercase & UPPERCASE,
//      Owner per-outlet tidak boleh memberi 'all' [QA-I007-02]).
//   4. BR-01-5 Owner terakhir & balapan paralel LAST_OWNER (termasuk lockout Owner 'all' [QA-I007-01]).
//   5. Keamanan PIN (format strict, PIN lemah/berurutan/berulang, argon2id, reset 5 kolom + cabut pos_pin,
//      0 kebocoran PIN/hash/token di respons/audit/outbox/log API).
//   6. Nonaktif -> sesi pos_pin & backoffice + PIN langsung tak berlaku, re-aktivasi tak pulihkan sesi,
//      balapan nonaktif/reset PIN || refresh paralel.
//   7. Validasi input strict (field ekstra, karakter kontrol/NUL/ESC-POS, batas panjang/outlet, duplikat paralel,
//      HTML/header keamanan JSON).
//   8. Audit ubah hak akses & aktivasi outlet (before/after, no-op, 0 outbox, append-only role app, trigger sesi).
//   9. Balapan PATCH paralel deterministik (field berbeda & sama, 0 lost update, rantai audit utuh).
//  10. RLS langsung role `app` (NOBYPASSRLS) pada iam.user, iam.user_outlet_role, iam.role, iam.auth_session,
//      iam.outlet, dan platform.audit_log.
//
// Env: `./lib/e1-client.mjs` + `./lib/pg-admin.mjs` (`E2E_DB_URL`, `E2E_APP_DB_URL`, `E2E_PSQL`).
// Tanpa literal rahasia/JWT di repo — seluruh akun, sandi, kunci, dan token uji dibangkitkan saat runtime.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';

import {
  ZERO_UUID,
  boLogin,
  boMe,
  boRefresh,
  boSession,
  createAccount,
  createTenant,
  createUser,
} from './lib/bo-fixture.mjs';
import {
  ID,
  PIN,
  T,
  assertApiError,
  b64url,
  call,
  guard,
  pinLogin,
  setupApiProbe,
  uuidv7,
} from './lib/e1-client.mjs';
import { APP_DB, DB, holdLock, lit, q, q1, qErr, waitAppBlocked } from './lib/pg-admin.mjs';

setupApiProbe(['kota', 'sinar', 'kotaK2', 'kotaKmg']);

const STAFF_PATH = '/iam/staff';
const STAFF_ITEM = (id) => `/iam/staff/${id}`;
const STAFF_PIN = (id) => `/iam/staff/${id}/pin`;

const EXPECTED_STAFF_KEYS = [
  'displayName',
  'hasAccount',
  'hasPin',
  'id',
  'outlets',
  'pinStatus',
  'roleCode',
  'status',
];

const createdTenants = [];
const createdOutlets = [];
const createdUsers = [];
const createdRoles = [];
const createdAccounts = [];
const issuedTokens = new Set();
const secretPins = new Set();

const dbGuard = (t, ...tokens) => {
  if (guard(t, ...tokens)) return true;
  if (!DB) return (t.skip('E2E_DB_URL kosong'), true);
  return false;
};

const appDbGuard = (t, ...tokens) => {
  if (dbGuard(t, ...tokens)) return true;
  if (!APP_DB) return (t.skip('E2E_APP_DB_URL kosong'), true);
  return false;
};

const randTag = () => randomBytes(4).toString('hex');

const randOutletCode = () => {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const buf = randomBytes(5);
  let out = 'S';
  for (const b of buf) out += letters[b % letters.length];
  return out;
};

function roleIdOf(tenantId, roleCode) {
  const id = q1(
    `select id from iam.role where tenant_id = ${lit(tenantId)} and code = ${lit(roleCode)} and is_system`,
  );
  assert.ok(id, `peran sistem ${roleCode} tidak ditemukan di tenant ${tenantId}`);
  return id;
}

/** Buat user baru di tenant + tautkan ke peran sistem di daftar outlet (`[null]` = semua outlet). */
function createStaffWithRole(tenantId, roleCode, outlets, name) {
  const userId = createUser(tenantId, name);
  createdUsers.push(userId);
  const roleId = roleIdOf(tenantId, roleCode);
  for (const oid of outlets) {
    q(
      `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
       values (${lit(uuidv7())}, ${lit(tenantId)}, ${lit(userId)}, ${lit(roleId)}, ${oid ? lit(oid) : 'null'})`,
    );
  }
  return userId;
}

/** Buat peran khusus dengan daftar izin tepat + tautkan ke user baru di outlet tertentu. */
function createCustomRoleStaff(tenantId, outletId, permissions, tag) {
  const roleId = uuidv7();
  const code = `qa_${tag}_${randomBytes(3).toString('hex')}`;
  q(
    `insert into iam.role (id, tenant_id, code, name, is_system)
     values (${lit(roleId)}, ${lit(tenantId)}, ${lit(code)}, ${lit(`QA ${tag}`)}, false)`,
  );
  for (const perm of permissions) {
    q(
      `insert into iam.role_permission (id, tenant_id, role_id, permission)
       values (${lit(uuidv7())}, ${lit(tenantId)}, ${lit(roleId)}, ${lit(perm)})`,
    );
  }
  const userId = createUser(tenantId, `QA ${tag} ${randTag()}`);
  createdRoles.push(roleId);
  createdUsers.push(userId);
  q(
    `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
     values (${lit(uuidv7())}, ${lit(tenantId)}, ${lit(userId)}, ${lit(roleId)}, ${outletId ? lit(outletId) : 'null'})`,
  );
  return { roleId, userId };
}

/** Buat outlet uji terisolasi di tenant tertentu. */
function createTestOutlet(tenantId, { status = 'active', paired = false } = {}) {
  const outletId = uuidv7();
  const code = randOutletCode();
  q(
    `insert into iam.outlet (id, tenant_id, code, name, timezone, day_cutoff, status, first_pos_paired_at)
     values (${lit(outletId)}, ${lit(tenantId)}, ${lit(code)}, ${lit(`QA Staff ${code}`)}, 'Asia/Jakarta', '04:00',
             ${lit(status)}, ${paired ? 'now()' : 'null'})`,
  );
  createdOutlets.push(outletId);
  return { outletId, code };
}

/**
 * Tenant uji terisolasi lengkap dengan 5 peran sistem (disalin dari tenant A), 2 outlet, & 2 Owner `'all'`.
 * Memakai tenant terpisah agar skenario BR-01-5 / lockout tidak pernah menyentuh Owner seed E1.
 */
function createIsolatedTenantWithOwners() {
  const t = createTenant('active');
  createdTenants.push(t.tenantId);
  createdUsers.push(t.userId);
  // Salin 5 peran sistem & izinnya dari tenant A agar identik dengan provisioning.
  const srcRoles = q(
    `select id, code, name, manual_discount_limit_bp from iam.role
      where tenant_id = ${lit(ID.tenantA)} and is_system`,
  );
  const roleMap = {};
  for (const [srcId, code, name, bp] of srcRoles) {
    const newRoleId = uuidv7();
    roleMap[code] = newRoleId;
    q(
      `insert into iam.role (id, tenant_id, code, name, is_system, manual_discount_limit_bp)
       values (${lit(newRoleId)}, ${lit(t.tenantId)}, ${lit(code)}, ${lit(name)}, true, ${Number(bp)})`,
    );
    const perms = q(
      `select permission from iam.role_permission where tenant_id = ${lit(ID.tenantA)} and role_id = ${lit(srcId)}`,
    );
    for (const [perm] of perms) {
      q(
        `insert into iam.role_permission (id, tenant_id, role_id, permission)
         values (${lit(uuidv7())}, ${lit(t.tenantId)}, ${lit(newRoleId)}, ${lit(perm)})`,
      );
    }
  }
  const o1 = createTestOutlet(t.tenantId, { status: 'active' });
  const o2 = createTestOutlet(t.tenantId, { status: 'active' });
  // Owner 1 (t.userId) & Owner 2 pada 'all'
  q(
    `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
     values (${lit(uuidv7())}, ${lit(t.tenantId)}, ${lit(t.userId)}, ${lit(roleMap.owner)}, null)`,
  );
  const owner2 = createStaffWithRole(t.tenantId, 'owner', [null], `QA Owner2 ${randTag()}`);
  return {
    tenantId: t.tenantId,
    owner1: t.userId,
    owner2,
    outlet1: o1.outletId,
    outlet2: o2.outletId,
    roles: roleMap,
  };
}

async function loginBackoffice(tenantId, userId, tag) {
  const acc = await createAccount([[tenantId, userId]], { tag });
  createdAccounts.push(acc.id);
  const sess = await boSession(acc);
  issuedTokens.add(sess.accessToken);
  issuedTokens.add(sess.refreshToken);
  return { acc, sess, auth: `Bearer ${sess.accessToken}` };
}

const staffAudits = (entityId, action) =>
  q(
    `select id, tenant_id, coalesce(outlet_id::text, ''), coalesce(actor_user_id::text, ''),
            action, result::text, entity_type, entity_id::text,
            coalesce(before::text, ''), coalesce(after::text, '')
       from platform.audit_log
      where entity_id = ${lit(entityId)}${action ? ` and action = ${lit(action)}` : ''}
      order by id`,
  );

const countAuditsFor = (entityId) =>
  Number(q1(`select count(*) from platform.audit_log where entity_id = ${lit(entityId)}`));

const userSnapshot = (userId) =>
  q(
    `select display_name, status::text, coalesce(pin_hash, ''),
            pin_failed_count, coalesce(pin_locked_until::text, ''),
            pin_consecutive_failures, coalesce(pin_blocked_at::text, ''),
            pin_reset_required::text,
            coalesce((select string_agg(role_id::text || ':' || coalesce(outlet_id::text, 'ALL'), ',' order by outlet_id nulls first)
                        from iam.user_outlet_role where user_id = u.id), '')
       from iam."user" u where id = ${lit(userId)}`,
  )[0];

const sessionStatuses = (userId, kind) =>
  q(
    `select status::text from iam.auth_session
      where user_id = ${lit(userId)}${kind ? ` and kind::text = ${lit(kind)}` : ''}
      order by id`,
  ).map((r) => r[0]);

const outboxCount = () => Number(q1('select count(*) from platform.outbox_event'));

const clearThrottle = () => q('delete from iam.pin_device_throttle');

const assertSecurityHeaders = (res) => {
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(res.headers.get('cache-control') ?? '', /no-store/);
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/);
};

/** Jalankan SQL sebagai role `app` (NOBYPASSRLS) dalam satu transaksi dengan `set_config` opsional. */
function appQuery(tenantSetting, sqlBody) {
  const setSql =
    tenantSetting === undefined
      ? ''
      : `select set_config('app.tenant_id', ${lit(tenantSetting)}, true);`;
  return q(`begin; ${setSql} ${sqlBody}; commit;`, APP_DB);
}

function appQueryErr(tenantSetting, sqlBody) {
  const setSql =
    tenantSetting === undefined
      ? ''
      : `select set_config('app.tenant_id', ${lit(tenantSetting)}, true);`;
  return qErr(`begin; ${setSql} ${sqlBody}; commit;`, APP_DB);
}

after(() => {
  if (!DB) return;
  clearThrottle();
  for (const accId of createdAccounts) {
    q(`delete from iam.auth_session where account_id = ${lit(accId)}`);
    q(`delete from platform.account_login_grant where account_id = ${lit(accId)}`);
    q(`delete from platform.user_tenant_membership where account_id = ${lit(accId)}`);
    q(`delete from platform.account where id = ${lit(accId)}`);
  }
  for (const userId of createdUsers) {
    q(`delete from iam.auth_session where user_id = ${lit(userId)}`);
    q(`delete from iam.user_outlet_role where user_id = ${lit(userId)}`);
    q(`delete from iam."user" where id = ${lit(userId)}`);
  }
  for (const roleId of createdRoles) {
    q(`delete from iam.role_permission where role_id = ${lit(roleId)}`);
    q(`delete from iam.role where id = ${lit(roleId)}`);
  }
  for (const outletId of createdOutlets) {
    q(`delete from iam.outlet where id = ${lit(outletId)}`);
  }
  for (const tenantId of createdTenants) {
    q(`delete from iam.auth_session where tenant_id = ${lit(tenantId)}`);
    q(`delete from iam.user_outlet_role where tenant_id = ${lit(tenantId)}`);
    q(`delete from iam.role_permission where tenant_id = ${lit(tenantId)}`);
    q(`delete from iam.role where tenant_id = ${lit(tenantId)}`);
    q(`delete from iam."user" where tenant_id = ${lit(tenantId)}`);
    q(`delete from iam.outlet where tenant_id = ${lit(tenantId)}`);
    q(`delete from platform.tenant where id = ${lit(tenantId)}`);
  }
});

describe('CORE_IAM-007: keamanan kelola staf (/iam/staff*)', () => {
  test('1. Isolasi tenant (IDOR staffId/outletId lintas tenant, decoy header/query, lintas skema token)', async (t) => {
    if (dbGuard(t, 'kota', 'sinar')) return;

    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'i007-owna');
    const ownerB = await loginBackoffice(ID.tenantB, ID.andi, 'i007-ownb');
    const targetA = createStaffWithRole(ID.tenantA, 'kasir', [ID.outletA], `QA IsoA ${randTag()}`);

    // Daftar A tanpa staf B dan sebaliknya
    const listA = await call('GET', STAFF_PATH, { auth: ownerA.auth });
    assert.equal(listA.status, 200, listA.text);
    const idsA = listA.json.staff.map((s) => s.id);
    assert.ok(idsA.includes(ID.rina) && idsA.includes(ID.sari) && idsA.includes(targetA));
    assert.ok(!idsA.includes(ID.andi) && !idsA.includes(ID.dewi));

    const listB = await call('GET', STAFF_PATH, { auth: ownerB.auth });
    assert.equal(listB.status, 200, listB.text);
    const idsB = listB.json.staff.map((s) => s.id);
    assert.ok(idsB.includes(ID.andi) && idsB.includes(ID.dewi));
    assert.ok(!idsB.includes(ID.rina) && !idsB.includes(ID.sari) && !idsB.includes(targetA));

    // IDOR staffId lintas tenant (A -> Dewi B, lowercase & UPPERCASE) vs UUID acak/nol/non-UUID/SQLi -> 404 byte-identik
    const dewiBefore = userSnapshot(ID.dewi);
    const dewiAuditsBefore = countAuditsFor(ID.dewi);
    const randId = uuidv7();

    const patchBase = await call('PATCH', STAFF_ITEM(randId), {
      auth: ownerA.auth,
      body: { displayName: 'Probe' },
    });
    assertApiError(patchBase, 404, 'NOT_FOUND');

    for (const badId of [
      ID.dewi,
      ID.dewi.toUpperCase(),
      ID.andi,
      ZERO_UUID,
      'not-a-uuid',
      encodeURIComponent("' OR 1=1--"),
      encodeURIComponent(`{${ID.dewi}}`),
    ]) {
      const rPatch = await call('PATCH', STAFF_ITEM(badId), {
        auth: ownerA.auth,
        body: { displayName: 'Hijack' },
      });
      assertApiError(rPatch, 404, 'NOT_FOUND');
      assert.equal(rPatch.text, patchBase.text, `respons PATCH berbeda untuk ${badId}`);
    }

    const pinBase = await call('PUT', STAFF_PIN(randId), {
      auth: ownerA.auth,
      body: { pin: '482915' },
    });
    assertApiError(pinBase, 404, 'NOT_FOUND');

    for (const badId of [ID.dewi, ID.dewi.toUpperCase(), ZERO_UUID, 'not-a-uuid']) {
      const rPin = await call('PUT', STAFF_PIN(badId), {
        auth: ownerA.auth,
        body: { pin: '482915' },
      });
      assertApiError(rPin, 404, 'NOT_FOUND');
      assert.equal(rPin.text, pinBase.text, `respons PUT pin berbeda untuk ${badId}`);
    }

    assert.deepEqual(userSnapshot(ID.dewi), dewiBefore);
    assert.equal(countAuditsFor(ID.dewi), dewiAuditsBefore);

    // IDOR outletId lintas tenant di POST & PATCH -> 422 OUTLET_NOT_FOUND byte-identik dengan UUID acak
    const randOutlet = uuidv7();
    const postRandOutlet = await call('POST', STAFF_PATH, {
      auth: ownerA.auth,
      body: { displayName: `QA OutR ${randTag()}`, roleCode: 'kasir', outlets: [randOutlet] },
    });
    assertApiError(postRandOutlet, 422, 'OUTLET_NOT_FOUND');

    for (const outlets of [[ID.outletB], [ID.outletB.toUpperCase()], [ID.outletA, ID.outletB]]) {
      const r = await call('POST', STAFF_PATH, {
        auth: ownerA.auth,
        body: { displayName: `QA OutB ${randTag()}`, roleCode: 'kasir', outlets },
      });
      assertApiError(r, 422, 'OUTLET_NOT_FOUND');
      assert.equal(r.text, postRandOutlet.text);
    }

    const targetBefore = userSnapshot(targetA);
    const patchRandOutlet = await call('PATCH', STAFF_ITEM(targetA), {
      auth: ownerA.auth,
      body: { outlets: [randOutlet] },
    });
    assertApiError(patchRandOutlet, 422, 'OUTLET_NOT_FOUND');
    const patchCrossOutlet = await call('PATCH', STAFF_ITEM(targetA), {
      auth: ownerA.auth,
      body: { outlets: [ID.outletB] },
    });
    assertApiError(patchCrossOutlet, 422, 'OUTLET_NOT_FOUND');
    assert.equal(patchCrossOutlet.text, patchRandOutlet.text);
    assert.deepEqual(userSnapshot(targetA), targetBefore);

    // Decoy headers & query diabaikan (tenant selalu dari JWT)
    const decoyList = await call(
      'GET',
      `${STAFF_PATH}?tenantId=${ID.tenantB}&outletId=${ID.outletB}`,
      {
        auth: ownerA.auth,
        headers: {
          'x-tenant-id': ID.tenantB,
          'x-outlet-id': ID.outletB,
          'outlet-id': ID.outletB,
        },
      },
    );
    assert.equal(decoyList.status, 200, decoyList.text);
    const decoyIds = decoyList.json.staff.map((s) => s.id);
    assert.ok(decoyIds.includes(ID.rina) && !decoyIds.includes(ID.dewi));

    // Lintas skema token (POS PIN Owner, Device, refresh backoffice, alg:none, kunci palsu, user disabled) -> 401
    const posLogin = await pinLogin(T.kota, ID.rina, PIN.rina);
    assert.equal(posLogin.status, 200, posLogin.text);
    const posBearer = `Bearer ${posLogin.json.accessToken}`;
    const algNone = `Bearer ${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({
      typ: 'backoffice_access',
      sub: ID.rina,
      tid: ID.tenantA,
      aid: ownerA.acc.id,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 900,
    })}.`;
    const fakeKey = generateKeyPairSync('ed25519').privateKey;
    const fakeInput = `${b64url({ alg: 'EdDSA', kid: 'k1' })}.${b64url({
      typ: 'backoffice_access',
      sub: ID.rina,
      tid: ID.tenantA,
      aid: ownerA.acc.id,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 900,
    })}`;
    const fakeSigned = `Bearer ${fakeInput}.${sign(null, Buffer.from(fakeInput), fakeKey).toString('base64url')}`;

    const disabledOwnerId = createStaffWithRole(
      ID.tenantA,
      'owner',
      [null],
      `QA DisOwn ${randTag()}`,
    );
    const disOwner = await loginBackoffice(ID.tenantA, disabledOwnerId, 'i007-disown');
    q(`update iam."user" set status = 'disabled' where id = ${lit(disabledOwnerId)}`);

    for (const badAuth of [
      undefined,
      posBearer,
      `Device ${T.kota}`,
      `Bearer ${ownerA.sess.refreshToken}`,
      algNone,
      fakeSigned,
      disOwner.auth,
    ]) {
      assertApiError(await call('GET', STAFF_PATH, { auth: badAuth }), 401, 'UNAUTHENTICATED');
      assertApiError(
        await call('PATCH', STAFF_ITEM(ID.dewi), {
          auth: badAuth,
          body: { displayName: 'Probe401' },
        }),
        401,
        'UNAUTHENTICATED',
      );
      assertApiError(
        await call('PUT', STAFF_PIN(ID.dewi), { auth: badAuth, body: { pin: '482915' } }),
        401,
        'UNAUTHENTICATED',
      );
    }
  });

  test('2. Penyempitan ke outlet yang diizinkan (CORE_IAM-010: Manager SNP, multi-outlet, peran tanpa izin, cabut instan)', async (t) => {
    if (dbGuard(t, 'kota')) return;

    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'i007-s2-own');
    const mgrId = createStaffWithRole(
      ID.tenantA,
      'manager',
      [ID.outletA],
      `QA MgrSnp ${randTag()}`,
    );
    const mgr = await loginBackoffice(ID.tenantA, mgrId, 'i007-s2-mgr');
    const onlyKmgId = createStaffWithRole(
      ID.tenantA,
      'kasir',
      [ID.outletAKmg],
      `QA OnlyKmg ${randTag()}`,
    );
    const multiId = createStaffWithRole(
      ID.tenantA,
      'kasir',
      [ID.outletA, ID.outletAKmg],
      `QA Multi ${randTag()}`,
    );
    const onlySnpId = createStaffWithRole(
      ID.tenantA,
      'kasir',
      [ID.outletA],
      `QA OnlySnp ${randTag()}`,
    );

    // Daftar Manager SNP hanya memuat staf beririsan SNP (tanpa Joko & onlyKmgId)
    const mgrList = await call('GET', STAFF_PATH, { auth: mgr.auth });
    assert.equal(mgrList.status, 200, mgrList.text);
    const mgrListIds = mgrList.json.staff.map((s) => s.id);
    assert.ok(mgrListIds.includes(ID.rina), 'Owner semua outlet harus terlihat Manager SNP');
    assert.ok(mgrListIds.includes(ID.sari), 'Kasir SNP harus terlihat Manager SNP');
    assert.ok(mgrListIds.includes(multiId), 'Staf SNP+KMG beririsan SNP harus terlihat');
    assert.ok(mgrListIds.includes(mgrId), 'Diri sendiri harus terlihat');
    assert.ok(!mgrListIds.includes(ID.joko), 'Joko (hanya KMG) tidak boleh terlihat Manager SNP');
    assert.ok(!mgrListIds.includes(onlyKmgId), 'Staf hanya KMG tidak boleh terlihat Manager SNP');

    // Manager SNP tambah kasir/barista/pelayan di SNP -> 201
    const createdByMgr = await call('POST', STAFF_PATH, {
      auth: mgr.auth,
      body: { displayName: `QA KasirMgr ${randTag()}`, roleCode: 'kasir', outlets: [ID.outletA] },
    });
    assert.equal(createdByMgr.status, 201, createdByMgr.text);
    createdUsers.push(createdByMgr.json.id);

    // Manager SNP tambah staf di KMG, SNP+KMG, atau 'all' -> 403 FORBIDDEN
    for (const outlets of [[ID.outletAKmg], [ID.outletA, ID.outletAKmg], 'all']) {
      assertApiError(
        await call('POST', STAFF_PATH, {
          auth: mgr.auth,
          body: { displayName: `QA BadOut ${randTag()}`, roleCode: 'kasir', outlets },
        }),
        403,
        'FORBIDDEN',
      );
    }

    // Manager SNP tidak boleh mengubah/PIN staf hanya-KMG maupun multi-outlet SNP+KMG
    for (const targetId of [onlyKmgId, multiId]) {
      const before = userSnapshot(targetId);
      const auditsBefore = countAuditsFor(targetId);
      for (const [method, path, body] of [
        ['PATCH', STAFF_ITEM(targetId), { displayName: `QA Hack ${randTag()}` }],
        ['PATCH', STAFF_ITEM(targetId), { roleCode: 'barista' }],
        ['PATCH', STAFF_ITEM(targetId), { outlets: [ID.outletA] }],
        ['PATCH', STAFF_ITEM(targetId), { status: 'disabled' }],
        ['PUT', STAFF_PIN(targetId), { pin: '482915' }],
      ]) {
        assertApiError(await call(method, path, { auth: mgr.auth, body }), 403, 'FORBIDDEN');
      }
      assert.deepEqual(userSnapshot(targetId), before);
      assert.equal(countAuditsFor(targetId), auditsBefore);
    }

    // Owner bisa mengubah multi-outlet
    const ownMulti = await call('PATCH', STAFF_ITEM(multiId), {
      auth: ownerA.auth,
      body: { roleCode: 'barista' },
    });
    assert.equal(ownMulti.status, 200, ownMulti.text);
    assert.equal(ownMulti.json.roleCode, 'barista');

    // Manager SNP tidak boleh memindahkan staf SNP ke KMG / SNP+KMG / 'all'
    for (const outlets of [[ID.outletAKmg], [ID.outletA, ID.outletAKmg], 'all']) {
      assertApiError(
        await call('PATCH', STAFF_ITEM(onlySnpId), { auth: mgr.auth, body: { outlets } }),
        403,
        'FORBIDDEN',
      );
    }

    // Peran tanpa iam.staff.manage (Kasir, Barista, Pelayan) -> 403 di semua endpoint
    for (const roleCode of ['kasir', 'barista', 'pelayan']) {
      const uid = createStaffWithRole(
        ID.tenantA,
        roleCode,
        [ID.outletA],
        `QA NoP ${roleCode} ${randTag()}`,
      );
      const low = await loginBackoffice(ID.tenantA, uid, `i007-${roleCode}`);
      assertApiError(await call('GET', STAFF_PATH, { auth: low.auth }), 403, 'FORBIDDEN');
      assertApiError(
        await call('POST', STAFF_PATH, {
          auth: low.auth,
          body: { displayName: `QA X ${randTag()}`, roleCode: 'kasir', outlets: [ID.outletA] },
        }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('PATCH', STAFF_ITEM(onlySnpId), {
          auth: low.auth,
          body: { displayName: 'Deny' },
        }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('PUT', STAFF_PIN(onlySnpId), { auth: low.auth, body: { pin: '482915' } }),
        403,
        'FORBIDDEN',
      );
    }

    // Owner dipersempit jadi Kasir di KMG (NULL Owner + KMG Kasir override): hanya boleh SNP, ditolak KMG & 'all'
    const narrowedOwnerId = createStaffWithRole(
      ID.tenantA,
      'owner',
      [null],
      `QA NarrowOwn ${randTag()}`,
    );
    q(
      `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
       values (${lit(uuidv7())}, ${lit(ID.tenantA)}, ${lit(narrowedOwnerId)},
               ${lit(roleIdOf(ID.tenantA, 'kasir'))}, ${lit(ID.outletAKmg)})`,
    );
    const narrowedOwner = await loginBackoffice(ID.tenantA, narrowedOwnerId, 'i007-narrow');
    assertApiError(
      await call('PATCH', STAFF_ITEM(onlyKmgId), {
        auth: narrowedOwner.auth,
        body: { displayName: 'NoKmg' },
      }),
      403,
      'FORBIDDEN',
    );
    assertApiError(
      await call('POST', STAFF_PATH, {
        auth: narrowedOwner.auth,
        body: { displayName: `QA NoAll ${randTag()}`, roleCode: 'kasir', outlets: 'all' },
      }),
      403,
      'FORBIDDEN',
    );

    // Pemindahan outlet & demosi Manager oleh Owner berlaku INSTAN pada JWT yang sama
    const moveMgr = await call('PATCH', STAFF_ITEM(mgrId), {
      auth: ownerA.auth,
      body: { outlets: [ID.outletAKmg] },
    });
    assert.equal(moveMgr.status, 200, moveMgr.text);
    const afterMoveList = await call('GET', STAFF_PATH, { auth: mgr.auth });
    assert.equal(afterMoveList.status, 200, afterMoveList.text);
    const afterMoveIds = afterMoveList.json.staff.map((s) => s.id);
    assert.ok(afterMoveIds.includes(onlyKmgId) && !afterMoveIds.includes(onlySnpId));
    assertApiError(
      await call('PATCH', STAFF_ITEM(onlySnpId), {
        auth: mgr.auth,
        body: { displayName: 'StaleScope' },
      }),
      403,
      'FORBIDDEN',
    );

    const demoteMgr = await call('PATCH', STAFF_ITEM(mgrId), {
      auth: ownerA.auth,
      body: { roleCode: 'kasir' },
    });
    assert.equal(demoteMgr.status, 200, demoteMgr.text);
    assertApiError(await call('GET', STAFF_PATH, { auth: mgr.auth }), 403, 'FORBIDDEN');
  });

  test('3. Anti-eskalasi hak (BR-01-6 pangkat, custom role subset izin, SELF_CHANGE_FORBIDDEN lowercase & UPPERCASE)', async (t) => {
    if (dbGuard(t, 'kota')) return;

    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'i007-s3-own');
    const mgrId = createStaffWithRole(ID.tenantA, 'manager', [ID.outletA], `QA Mgr3 ${randTag()}`);
    const mgr = await loginBackoffice(ID.tenantA, mgrId, 'i007-s3-mgr');
    const peerMgrId = createStaffWithRole(
      ID.tenantA,
      'manager',
      [ID.outletA],
      `QA PeerMgr ${randTag()}`,
    );
    const snpKasirId = createStaffWithRole(
      ID.tenantA,
      'kasir',
      [ID.outletA],
      `QA Kasir3 ${randTag()}`,
    );

    // Manager tidak boleh membuat staf setara (manager) atau lebih tinggi (owner)
    for (const roleCode of ['manager', 'owner']) {
      assertApiError(
        await call('POST', STAFF_PATH, {
          auth: mgr.auth,
          body: { displayName: `QA Esc ${roleCode} ${randTag()}`, roleCode, outlets: [ID.outletA] },
        }),
        403,
        'FORBIDDEN',
      );
    }

    // Manager tidak boleh menaikkan kasir jadi manager/owner
    for (const roleCode of ['manager', 'owner']) {
      assertApiError(
        await call('PATCH', STAFF_ITEM(snpKasirId), { auth: mgr.auth, body: { roleCode } }),
        403,
        'FORBIDDEN',
      );
    }

    // Manager tidak boleh mengubah/PIN sesama Manager maupun Owner Rina
    for (const targetId of [peerMgrId, ID.rina]) {
      const before = userSnapshot(targetId);
      assertApiError(
        await call('PATCH', STAFF_ITEM(targetId), { auth: mgr.auth, body: { displayName: 'Esc' } }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('PATCH', STAFF_ITEM(targetId), { auth: mgr.auth, body: { status: 'disabled' } }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('PUT', STAFF_PIN(targetId), { auth: mgr.auth, body: { pin: '482915' } }),
        403,
        'FORBIDDEN',
      );
      assert.deepEqual(userSnapshot(targetId), before);
    }

    // Staf tanpa penugasan: Manager ditolak 403 (tidak bisa membajak staf tak bertuan)
    const unassignedId = createUser(ID.tenantA, `QA Unassigned ${randTag()}`);
    createdUsers.push(unassignedId);
    assertApiError(
      await call('PATCH', STAFF_ITEM(unassignedId), {
        auth: mgr.auth,
        body: { roleCode: 'kasir', outlets: [ID.outletA] },
      }),
      403,
      'FORBIDDEN',
    );

    // Peran kustom hanya memegang iam.staff.manage (tanpa izin kasir) tidak boleh membuat kasir (eskalasi izin).
    // Hapus segera sesudah uji agar GET /iam/staff (yang menvalidasi 5 peran sistem) di test lain tidak gagal encode.
    const custom = createCustomRoleStaff(ID.tenantA, ID.outletA, ['iam.staff.manage'], 'minstaff');
    const customActor = await loginBackoffice(ID.tenantA, custom.userId, 'i007-custom');
    try {
      assertApiError(
        await call('POST', STAFF_PATH, {
          auth: customActor.auth,
          body: {
            displayName: `QA CustomEsc ${randTag()}`,
            roleCode: 'kasir',
            outlets: [ID.outletA],
          },
        }),
        403,
        'FORBIDDEN',
      );
    } finally {
      q(`delete from iam.user_outlet_role where user_id = ${lit(custom.userId)}`);
    }

    // Diri sendiri: peran (termasuk naik jadi owner), outlet, status -> 403 SELF_CHANGE_FORBIDDEN (lowercase & UPPERCASE)
    for (const [actor, selfId] of [
      [mgr, mgrId],
      [mgr, mgrId.toUpperCase()],
      [ownerA, ID.rina],
      [ownerA, ID.rina.toUpperCase()],
    ]) {
      for (const body of [
        { roleCode: 'owner' },
        { roleCode: 'kasir' },
        { outlets: 'all' },
        { outlets: [ID.outletA] },
        { status: 'disabled' },
        { displayName: 'Combo', roleCode: 'owner' },
      ]) {
        assertApiError(
          await call('PATCH', STAFF_ITEM(selfId), { auth: actor.auth, body }),
          403,
          'SELF_CHANGE_FORBIDDEN',
        );
      }
    }

    // Diri sendiri BOLEH mengubah displayName (200) dan PIN sendiri (204, sesi backoffice tetap hidup)
    const newSelfName = `QA MgrSelf ${randTag()}`;
    const renameSelf = await call('PATCH', STAFF_ITEM(mgrId), {
      auth: mgr.auth,
      body: { displayName: newSelfName },
    });
    assert.equal(renameSelf.status, 200, renameSelf.text);
    assert.equal(renameSelf.json.displayName, newSelfName);

    const selfPin = await call('PUT', STAFF_PIN(mgrId), {
      auth: mgr.auth,
      body: { pin: '583924' },
    });
    secretPins.add('583924');
    assert.equal(selfPin.status, 204, selfPin.text);
    // Sesi backoffice tetap aktif sesudah atur PIN sendiri
    const meAfterPin = await boMe(mgr.sess.accessToken);
    assert.equal(meAfterPin.status, 200, meAfterPin.text);
  });

  test('4. BR-01-5 Owner terakhir: balapan nonaktif/turunkan paralel LAST_OWNER (2 Owner aktif)', async (t) => {
    if (dbGuard(t, 'kota')) return;

    const iso = createIsolatedTenantWithOwners();
    const own1 = await loginBackoffice(iso.tenantId, iso.owner1, 'i007-o1');
    const own2 = await loginBackoffice(iso.tenantId, iso.owner2, 'i007-o2');

    // Balapan deterministik: kedua request tertahan di pg_advisory_lock('iam.owner-guard:<tenant>')
    // lalu dilepas bersamaan -> tepat satu 200, satu 409 LAST_OWNER, tenant tetap >=1 Owner aktif.
    const activeOwners = () =>
      Number(
        q1(
          `select count(distinct u.id) from iam."user" u
             join iam.user_outlet_role a on a.user_id = u.id
             join iam.role r on r.id = a.role_id and r.code = 'owner' and r.is_system
            where u.tenant_id = ${lit(iso.tenantId)} and u.status = 'active'`,
        ),
      );

    const lock = await holdLock(
      `select pg_advisory_xact_lock(hashtextextended(${lit(`iam.owner-guard:${iso.tenantId}`)}, 0))`,
    );
    let r1;
    let r2;
    try {
      const p1 = call('PATCH', STAFF_ITEM(iso.owner2), {
        auth: own1.auth,
        body: { status: 'disabled' },
      });
      const p2 = call('PATCH', STAFF_ITEM(iso.owner1), {
        auth: own2.auth,
        body: { roleCode: 'manager' },
      });
      await waitAppBlocked(2);
      await lock.release();
      [r1, r2] = await Promise.all([p1, p2]);
    } catch (e) {
      await lock.release().catch(() => undefined);
      throw e;
    }

    const pair = [r1, r2]
      .map((r) => (r.status === 200 ? '200' : `${String(r.status)}:${r.json?.code}`))
      .sort();
    assert.deepEqual(pair, ['200', '409:LAST_OWNER']);
    assert.equal(activeOwners(), 1);
  });

  test('5. Keamanan PIN: format, PIN lemah/berulang/berurutan, argon2id, reset 5 kolom + cabut pos_pin, & 0 kebocoran', async (t) => {
    if (dbGuard(t, 'kota', 'kotaK2')) return;
    clearThrottle();

    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'i007-s6-own');
    const pin1 = '492817';
    const pin2 = '836194';
    secretPins.add(pin1);
    secretPins.add(pin2);

    // Buat staf ber-PIN kuat -> 201, respons tepat 8 field kontrak, hash argon2id di DB
    const created = await call('POST', STAFF_PATH, {
      auth: ownerA.auth,
      body: {
        displayName: `QA PinStaf ${randTag()}`,
        roleCode: 'kasir',
        outlets: [ID.outletA],
        pin: pin1,
      },
    });
    assert.equal(created.status, 201, created.text);
    const staffId = created.json.id;
    createdUsers.push(staffId);
    assert.deepEqual(Object.keys(created.json).sort(), EXPECTED_STAFF_KEYS);
    assert.equal(created.json.hasPin, true);
    assert.equal(created.json.pinStatus, 'normal');
    assert.ok(!created.text.includes(pin1) && !created.text.includes('argon2'));

    const storedHash = q1(`select pin_hash from iam."user" where id = ${lit(staffId)}`);
    assert.match(storedHash, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/, 'PIN wajib di-hash argon2id');
    assert.ok(!storedHash.includes(pin1));

    // Format PIN tidak sah -> 400 VALIDATION
    for (const badPin of [
      '12345',
      '1234567',
      'abcdef',
      '12 456',
      '12345\n',
      '٠١٢٣٤٥',
      '',
      123456,
      null,
    ]) {
      assertApiError(
        await call('POST', STAFF_PATH, {
          auth: ownerA.auth,
          body: {
            displayName: `QA BadPin ${randTag()}`,
            roleCode: 'kasir',
            outlets: [ID.outletA],
            pin: badPin,
          },
        }),
        400,
        'VALIDATION',
      );
      assertApiError(
        await call('PUT', STAFF_PIN(staffId), { auth: ownerA.auth, body: { pin: badPin } }),
        400,
        'VALIDATION',
      );
    }

    // PIN lemah (sama semua / berurutan naik / turun) -> 422 PIN_WEAK tanpa mutasi/audit
    const auditsBeforeWeak = countAuditsFor(staffId);
    for (const weakPin of [
      '000000',
      '111111',
      '999999',
      '012345',
      '123456',
      '456789',
      '987654',
      '654321',
      '543210',
    ]) {
      assertApiError(
        await call('POST', STAFF_PATH, {
          auth: ownerA.auth,
          body: {
            displayName: `QA WeakPin ${randTag()}`,
            roleCode: 'kasir',
            outlets: [ID.outletA],
            pin: weakPin,
          },
        }),
        422,
        'PIN_WEAK',
      );
      assertApiError(
        await call('PUT', STAFF_PIN(staffId), { auth: ownerA.auth, body: { pin: weakPin } }),
        422,
        'PIN_WEAK',
      );
    }
    assert.equal(countAuditsFor(staffId), auditsBeforeWeak);
    assert.equal(q1(`select pin_hash from iam."user" where id = ${lit(staffId)}`), storedHash);

    // Login PIN di K1 & K2 + login backoffice untuk staf ini, lalu simulasikan blocked + locked + pin_reset_required
    const s1 = await pinLogin(T.kota, staffId, pin1);
    const s2 = await pinLogin(T.kotaK2, staffId, pin1);
    assert.equal(s1.status, 200, s1.text);
    assert.equal(s2.status, 200, s2.text);
    issuedTokens.add(s1.json.accessToken);
    issuedTokens.add(s1.json.refreshToken);
    issuedTokens.add(s2.json.accessToken);
    issuedTokens.add(s2.json.refreshToken);
    const boOfStaff = await loginBackoffice(ID.tenantA, staffId, 'i007-pin-bo');

    q(
      `update iam."user"
          set pin_failed_count = 4,
              pin_locked_until = now() + interval '10 minutes',
              pin_consecutive_failures = 10,
              pin_blocked_at = now(),
              pin_reset_required = true
        where id = ${lit(staffId)}`,
    );

    const listBeforeReset = await call('GET', STAFF_PATH, { auth: ownerA.auth });
    const rowBeforeReset = listBeforeReset.json.staff.find((s) => s.id === staffId);
    assert.equal(rowBeforeReset?.pinStatus, 'reset_required');

    // Reset PIN -> 204, 5 kolom PIN kosong, semua pos_pin revoked, backoffice TETAP aktif, PIN lama gagal, PIN baru 200
    const resetRes = await call('PUT', STAFF_PIN(staffId), {
      auth: ownerA.auth,
      body: { pin: pin2 },
    });
    assert.equal(resetRes.status, 204, resetRes.text);
    assert.equal(resetRes.text, '');

    const pinCols = q(
      `select pin_failed_count, coalesce(pin_locked_until::text, ''), pin_consecutive_failures,
              coalesce(pin_blocked_at::text, ''), pin_reset_required::text, pin_hash
         from iam."user" where id = ${lit(staffId)}`,
    )[0];
    assert.deepEqual(pinCols.slice(0, 5), ['0', '', '0', '', 'false']);
    assert.match(pinCols[5], /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
    assert.notEqual(pinCols[5], storedHash);

    assert.ok(!sessionStatuses(staffId, 'pos_pin').includes('active'));
    assert.ok(sessionStatuses(staffId, 'backoffice').includes('active'));
    assertApiError(
      await call('POST', '/auth/refresh', {
        auth: `Device ${T.kota}`,
        body: { refreshToken: s1.json.refreshToken },
      }),
      401,
    );
    assertApiError(
      await call('POST', '/auth/refresh', {
        auth: `Device ${T.kotaK2}`,
        body: { refreshToken: s2.json.refreshToken },
      }),
      401,
    );
    assert.equal((await boMe(boOfStaff.sess.accessToken)).status, 200);
    assertApiError(await pinLogin(T.kota, staffId, pin1), 401, 'INVALID_CREDENTIALS');
    const loginNew = await pinLogin(T.kota, staffId, pin2);
    assert.equal(loginNew.status, 200, loginNew.text);

    // Nol kebocoran PIN / hash / token di audit_log, outbox_event, & E2E_API_LOG
    const auditDump = JSON.stringify(staffAudits(staffId));
    for (const needle of [pin1, pin2, '$argon2id$', storedHash, pinCols[5]]) {
      assert.ok(!auditDump.includes(needle), `audit_log membocorkan ${needle.slice(0, 12)}`);
    }
    const outboxDump = q(
      `select payload::text from platform.outbox_event where tenant_id = ${lit(ID.tenantA)}`,
    ).join('\n');
    for (const needle of [pin1, pin2, '$argon2id$']) {
      assert.ok(!outboxDump.includes(needle), `outbox membocorkan ${needle}`);
    }
    if (process.env.E2E_API_LOG) {
      const apiLog = readFileSync(process.env.E2E_API_LOG, 'utf8');
      for (const needle of [pin1, pin2, '$argon2id$', ...secretPins, ...issuedTokens]) {
        assert.ok(!apiLog.includes(needle), `E2E_API_LOG membocorkan nilai rahasia`);
      }
    }
  });

  test('6. Nonaktif -> sesi pos_pin & backoffice + PIN langsung tak berlaku; re-aktivasi tak pulihkan; balapan revoke || refresh', async (t) => {
    if (dbGuard(t, 'kota', 'kotaK2')) return;
    clearThrottle();

    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'i007-s7-own');
    const pin = '739152';
    secretPins.add(pin);
    const created = await call('POST', STAFF_PATH, {
      auth: ownerA.auth,
      body: {
        displayName: `QA DisStaf ${randTag()}`,
        roleCode: 'manager',
        outlets: [ID.outletA],
        pin,
      },
    });
    assert.equal(created.status, 201, created.text);
    const staffId = created.json.id;
    createdUsers.push(staffId);

    // Aktifkan sesi backoffice + 2 sesi pos_pin (K1 & K2)
    const bo = await loginBackoffice(ID.tenantA, staffId, 'i007-s7-bo');
    const p1 = await pinLogin(T.kota, staffId, pin);
    const p2 = await pinLogin(T.kotaK2, staffId, pin);
    assert.equal(p1.status, 200, p1.text);
    assert.equal(p2.status, 200, p2.text);

    // Pastikan keduanya bekerja sebelum nonaktif
    assert.equal((await boMe(bo.sess.accessToken)).status, 200);
    assert.notEqual(
      (await call('GET', '/shifts/current', { auth: `Bearer ${p1.json.accessToken}` })).status,
      401,
    );
    const posBefore = await call('GET', '/pos/staff', { auth: `Device ${T.kota}` });
    assert.ok(posBefore.json.staff.some((s) => s.id === staffId));

    // Nonaktifkan staf -> 200
    const dis = await call('PATCH', STAFF_ITEM(staffId), {
      auth: ownerA.auth,
      body: { status: 'disabled' },
    });
    assert.equal(dis.status, 200, dis.text);
    assert.equal(dis.json.status, 'disabled');

    // Seluruh token lama (pos_pin & backoffice access + refresh) dan login baru (PIN & backoffice) langsung 401
    assertApiError(await boMe(bo.sess.accessToken), 401, 'UNAUTHENTICATED');
    assertApiError(await call('GET', STAFF_PATH, { auth: bo.auth }), 401, 'UNAUTHENTICATED');
    assertApiError(await boRefresh(bo.sess.refreshToken), 401, 'UNAUTHENTICATED');
    assertApiError(await boLogin(bo.acc.email, bo.acc.password), 403, 'NO_ACTIVE_MEMBERSHIP');
    assertApiError(
      await call('GET', '/shifts/current', { auth: `Bearer ${p1.json.accessToken}` }),
      401,
      'UNAUTHENTICATED',
    );
    assertApiError(
      await call('POST', '/auth/refresh', {
        auth: `Device ${T.kota}`,
        body: { refreshToken: p1.json.refreshToken },
      }),
      401,
    );
    assertApiError(
      await call('POST', '/auth/refresh', {
        auth: `Device ${T.kotaK2}`,
        body: { refreshToken: p2.json.refreshToken },
      }),
      401,
    );
    assertApiError(await pinLogin(T.kota, staffId, pin), 401, 'INVALID_CREDENTIALS');

    // Hilang dari GET /pos/staff & 0 sesi active di DB
    const posAfter = await call('GET', '/pos/staff', { auth: `Device ${T.kota}` });
    assert.ok(!posAfter.json.staff.some((s) => s.id === staffId));
    assert.ok(!sessionStatuses(staffId).includes('active'));

    // Nama staf nonaktif boleh dipakai staf baru; re-aktivasi staf lama bentrok -> 409 NAME_TAKEN
    const twin = await call('POST', STAFF_PATH, {
      auth: ownerA.auth,
      body: {
        displayName: created.json.displayName.toUpperCase(),
        roleCode: 'kasir',
        outlets: [ID.outletA],
      },
    });
    assert.equal(twin.status, 201, twin.text);
    createdUsers.push(twin.json.id);
    assertApiError(
      await call('PATCH', STAFF_ITEM(staffId), { auth: ownerA.auth, body: { status: 'active' } }),
      409,
      'NAME_TAKEN',
    );

    // Ganti nama staf lama + aktifkan kembali -> sesi lama TETAP 401 (tidak pulih)
    const react = await call('PATCH', STAFF_ITEM(staffId), {
      auth: ownerA.auth,
      body: { displayName: `QA React ${randTag()}`, status: 'active' },
    });
    assert.equal(react.status, 200, react.text);
    assertApiError(await boRefresh(bo.sess.refreshToken), 401, 'UNAUTHENTICATED');
    assertApiError(
      await call('POST', '/auth/refresh', {
        auth: `Device ${T.kota}`,
        body: { refreshToken: p1.json.refreshToken },
      }),
      401,
    );

    // Balapan nonaktif / reset PIN || refresh paralel (2 family pos_pin + 1 family backoffice, 6 putaran)
    for (let i = 0; i < 6; i++) {
      q(`update iam."user" set status = 'active' where id = ${lit(staffId)}`);
      const fBo = await boSession(bo.acc);
      const f1 = await pinLogin(T.kota, staffId, pin);
      const f2 = await pinLogin(T.kotaK2, staffId, pin);
      assert.equal(f1.status, 200);
      assert.equal(f2.status, 200);

      const isDisable = i % 2 === 0;
      const [actRes, r1, r2, rBo] = await Promise.all([
        isDisable
          ? call('PATCH', STAFF_ITEM(staffId), { auth: ownerA.auth, body: { status: 'disabled' } })
          : call('PUT', STAFF_PIN(staffId), { auth: ownerA.auth, body: { pin } }),
        call('POST', '/auth/refresh', {
          auth: `Device ${T.kota}`,
          body: { refreshToken: f1.json.refreshToken },
        }),
        call('POST', '/auth/refresh', {
          auth: `Device ${T.kotaK2}`,
          body: { refreshToken: f2.json.refreshToken },
        }),
        boRefresh(fBo.refreshToken),
      ]);
      assert.ok([200, 204].includes(actRes.status), `balapan #${String(i)} gagal: ${actRes.text}`);
      for (const r of [r1, r2, rBo]) {
        assert.ok([200, 401].includes(r.status), `refresh tak terduga: ${r.status} ${r.text}`);
      }
      // Jika refresh pos_pin menang duluan sebelum cabut, token penggantinya wajib 401 sesudah commit
      if (r1.status === 200) {
        assertApiError(
          await call('POST', '/auth/refresh', {
            auth: `Device ${T.kota}`,
            body: { refreshToken: r1.json.refreshToken },
          }),
          401,
        );
      }
      if (r2.status === 200) {
        assertApiError(
          await call('POST', '/auth/refresh', {
            auth: `Device ${T.kotaK2}`,
            body: { refreshToken: r2.json.refreshToken },
          }),
          401,
        );
      }
      if (isDisable) {
        assert.ok(!sessionStatuses(staffId).includes('active'));
        if (rBo.status === 200) assertApiError(await boRefresh(rBo.json.refreshToken), 401);
      } else {
        assert.ok(!sessionStatuses(staffId, 'pos_pin').includes('active'));
      }
    }
  });

  test('7. Validasi input strict: field ekstra, karakter kontrol/NUL/ESC-POS, batas, duplikat paralel, HTML & header keamanan', async (t) => {
    if (dbGuard(t, 'kota')) return;

    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'i007-s8-own');
    const targetId = createStaffWithRole(ID.tenantA, 'kasir', [ID.outletA], `QA Val ${randTag()}`);
    const before = userSnapshot(targetId);
    const auditsBefore = countAuditsFor(targetId);

    // Field ekstra (strictObject) pada POST, PATCH, PUT pin -> 400 VALIDATION
    for (const extra of [
      { tenantId: ID.tenantB },
      { id: uuidv7() },
      { pinHash: 'x' },
      { pin_hash: 'x' },
      { status: 'disabled' },
      { isSystem: true },
      { accountId: uuidv7() },
      { unknownField: 1 },
    ]) {
      assertApiError(
        await call('POST', STAFF_PATH, {
          auth: ownerA.auth,
          body: {
            displayName: `QA Ext ${randTag()}`,
            roleCode: 'kasir',
            outlets: [ID.outletA],
            ...extra,
          },
        }),
        400,
        'VALIDATION',
      );
    }
    assertApiError(
      await call('PATCH', STAFF_ITEM(targetId), {
        auth: ownerA.auth,
        body: { displayName: 'Ok', tenantId: ID.tenantB },
      }),
      400,
      'VALIDATION',
    );
    assertApiError(
      await call('PUT', STAFF_PIN(targetId), {
        auth: ownerA.auth,
        body: { pin: '482915', pinFailedCount: 0 },
      }),
      400,
      'VALIDATION',
    );
    // PATCH kosong & JSON rusak
    assertApiError(
      await call('PATCH', STAFF_ITEM(targetId), { auth: ownerA.auth, body: {} }),
      400,
      'VALIDATION',
    );
    const badJson = await call('POST', STAFF_PATH, { auth: ownerA.auth, body: '{broken' });
    assert.equal(badJson.status, 400, badJson.text);

    // Karakter kontrol C0/DEL/C1, NUL, ESC/POS, baris baru (LS/PS) pada displayName -> 400 VALIDATION (bukan 500!)
    const controlPayloads = [
      'Nama\u0000Nul',
      '\x1bp\x01\x19\xfaDrawer',
      '\x1dV\x01Cut',
      '\x1b@Reset',
      'Bel\x07',
      'Back\x08',
      'Tab\tNama',
      'Baris\nDua',
      'CR\rNama',
      'Del\x7f',
      'NEL\u0085Nama',
      'CSI\u009b31m',
      'LS\u2028Nama',
      'PS\u2029Nama',
    ];
    for (const badName of controlPayloads) {
      assertApiError(
        await call('POST', STAFF_PATH, {
          auth: ownerA.auth,
          body: { displayName: badName, roleCode: 'kasir', outlets: [ID.outletA] },
        }),
        400,
        'VALIDATION',
      );
      assertApiError(
        await call('PATCH', STAFF_ITEM(targetId), {
          auth: ownerA.auth,
          body: { displayName: badName },
        }),
        400,
        'VALIDATION',
      );
    }

    // Batas panjang nama (0, spasi saja, 41 -> 400; 1 & 40 setelah trim -> 201)
    for (const badName of ['', '   ', 'A'.repeat(41)]) {
      assertApiError(
        await call('POST', STAFF_PATH, {
          auth: ownerA.auth,
          body: { displayName: badName, roleCode: 'kasir', outlets: [ID.outletA] },
        }),
        400,
        'VALIDATION',
      );
    }
    const maxName = `Q${'x'.repeat(35)}${randTag().slice(0, 4)}`;
    const okMax = await call('POST', STAFF_PATH, {
      auth: ownerA.auth,
      body: { displayName: `  ${maxName}  `, roleCode: 'pelayan', outlets: [ID.outletA] },
    });
    assert.equal(okMax.status, 201, okMax.text);
    assert.equal(okMax.json.displayName, maxName);
    createdUsers.push(okMax.json.id);

    // outlets invalid: [], >20, duplikat (sama & beda huruf), string asing, roleCode asing -> 400 VALIDATION
    for (const body of [
      { displayName: `QA O1 ${randTag()}`, roleCode: 'kasir', outlets: [] },
      {
        displayName: `QA O2 ${randTag()}`,
        roleCode: 'kasir',
        outlets: Array.from({ length: 21 }, () => uuidv7()),
      },
      { displayName: `QA O3 ${randTag()}`, roleCode: 'kasir', outlets: [ID.outletA, ID.outletA] },
      {
        displayName: `QA O4 ${randTag()}`,
        roleCode: 'kasir',
        outlets: [ID.outletA, ID.outletA.toUpperCase()],
      },
      { displayName: `QA O5 ${randTag()}`, roleCode: 'kasir', outlets: 'any' },
      { displayName: `QA O6 ${randTag()}`, roleCode: 'kasir', outlets: ['not-uuid'] },
      { displayName: `QA O7 ${randTag()}`, roleCode: 'superadmin', outlets: [ID.outletA] },
    ]) {
      assertApiError(
        await call('POST', STAFF_PATH, { auth: ownerA.auth, body }),
        400,
        'VALIDATION',
      );
    }

    assert.deepEqual(userSnapshot(targetId), before);
    assert.equal(countAuditsFor(targetId), auditsBefore);

    // Nama duplikat case-insensitive & trimmed -> 409 NAME_TAKEN; 2x POST paralel -> tepat [201, 409]
    assertApiError(
      await call('POST', STAFF_PATH, {
        auth: ownerA.auth,
        body: { displayName: '  sari  ', roleCode: 'kasir', outlets: [ID.outletA] },
      }),
      409,
      'NAME_TAKEN',
    );
    const raceName = `QA Kembar ${randTag()}`;
    const [pA, pB] = await Promise.all([
      call('POST', STAFF_PATH, {
        auth: ownerA.auth,
        body: { displayName: raceName, roleCode: 'kasir', outlets: [ID.outletA] },
      }),
      call('POST', STAFF_PATH, {
        auth: ownerA.auth,
        body: { displayName: raceName.toUpperCase(), roleCode: 'kasir', outlets: [ID.outletA] },
      }),
    ]);
    assert.deepEqual([pA.status, pB.status].sort(), [201, 409]);
    for (const r of [pA, pB]) if (r.status === 201) createdUsers.push(r.json.id);

    // Payload HTML/script tersimpan sebagai teks JSON dengan header keamanan penuh
    const htmlRes = await call('POST', STAFF_PATH, {
      auth: ownerA.auth,
      body: {
        displayName: `<script>alert('${randTag().slice(0, 4)}')</script>`,
        roleCode: 'kasir',
        outlets: [ID.outletA],
      },
    });
    assert.equal(htmlRes.status, 201, htmlRes.text);
    createdUsers.push(htmlRes.json.id);
    assertSecurityHeaders(htmlRes);
    assert.match(htmlRes.headers.get('content-type') ?? '', /application\/json/);

    if (process.env.E2E_API_LOG) {
      assert.ok(!readFileSync(process.env.E2E_API_LOG).includes(0), 'E2E_API_LOG memuat byte NUL');
    }
  });

  test('8. Audit ubah hak akses & aktivasi outlet, no-op, 0 outbox, & append-only', async (t) => {
    if (appDbGuard(t, 'kota')) return;

    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'i007-s9-own');
    const outboxBefore = outboxCount();

    // Tambah staf & ubah hak akses (roleCode + outlets) -> audit iam.staff.create & iam.staff.update lengkap
    const st = await call('POST', STAFF_PATH, {
      auth: ownerA.auth,
      body: {
        displayName: `QA Aud ${randTag()}`,
        roleCode: 'kasir',
        outlets: [ID.outletA],
      },
    });
    assert.equal(st.status, 201, st.text);
    const sid = st.json.id;
    createdUsers.push(sid);

    const createAudits = staffAudits(sid, 'iam.staff.create');
    assert.equal(createAudits.length, 1);
    assert.equal(createAudits[0][1], ID.tenantA);
    assert.equal(createAudits[0][3], ID.rina);
    assert.equal(createAudits[0][7], sid);
    assert.deepEqual(JSON.parse(createAudits[0][9]), {
      displayName: st.json.displayName,
      roleCode: 'kasir',
      outlets: [ID.outletA],
      pinSet: false,
    });

    // Ubah hak akses (kasir SNP -> manager SNP+KMG) via UPPERCASE path UUID -> entity_id tetap lowercase kanonik
    const sortedPair = [ID.outletA, ID.outletAKmg].sort();
    const upd1 = await call('PATCH', STAFF_ITEM(sid.toUpperCase()), {
      auth: ownerA.auth,
      body: { roleCode: 'manager', outlets: sortedPair },
    });
    assert.equal(upd1.status, 200, upd1.text);
    const updAudits1 = staffAudits(sid, 'iam.staff.update');
    assert.equal(updAudits1.length, 1);
    assert.equal(updAudits1[0][7], sid, 'entity_id audit wajib lowercase kanonik');
    assert.deepEqual(JSON.parse(updAudits1[0][8]), { roleCode: 'kasir', outlets: [ID.outletA] });
    assert.deepEqual(JSON.parse(updAudits1[0][9]), { roleCode: 'manager', outlets: sortedPair });

    // No-op PATCH (termasuk urutan outlets dibalik tanpa ubah peran) -> 200, 0 audit baru
    const revPair = [...sortedPair].reverse();
    const noop = await call('PATCH', STAFF_ITEM(sid), {
      auth: ownerA.auth,
      body: { roleCode: 'manager', outlets: revPair },
    });
    assert.equal(noop.status, 200, noop.text);
    assert.equal(staffAudits(sid, 'iam.staff.update').length, 1);

    // Aktivasi outlet (G1-8, BR-01-2) pada tenant uji terisolasi (Owner tanpa PIN):
    // kasir tanpa PIN & barista ber-PIN -> tetap setup; kasir ber-PIN -> active + audit outlet.activate
    const iso = createIsolatedTenantWithOwners();
    const isoOwn = await loginBackoffice(iso.tenantId, iso.owner1, 'i007-act');
    const setupPaired = createTestOutlet(iso.tenantId, { status: 'setup', paired: true });
    const setupUnpaired = createTestOutlet(iso.tenantId, { status: 'setup', paired: false });

    const c1 = await call('POST', STAFF_PATH, {
      auth: isoOwn.auth,
      body: {
        displayName: `QA NoPin ${randTag()}`,
        roleCode: 'kasir',
        outlets: [setupPaired.outletId],
      },
    });
    assert.equal(c1.status, 201, c1.text);
    const c2 = await call('POST', STAFF_PATH, {
      auth: isoOwn.auth,
      body: {
        displayName: `QA BarPin ${randTag()}`,
        roleCode: 'barista',
        outlets: [setupPaired.outletId],
        pin: '482915',
      },
    });
    assert.equal(c2.status, 201, c2.text);
    assert.equal(
      q1(`select status::text from iam.outlet where id = ${lit(setupPaired.outletId)}`),
      'setup',
    );
    const c3 = await call('POST', STAFF_PATH, {
      auth: isoOwn.auth,
      body: {
        displayName: `QA KasPin ${randTag()}`,
        roleCode: 'kasir',
        outlets: [setupPaired.outletId, setupUnpaired.outletId],
        pin: '482916',
      },
    });
    assert.equal(c3.status, 201, c3.text);
    assert.equal(
      q1(`select status::text from iam.outlet where id = ${lit(setupPaired.outletId)}`),
      'active',
    );
    assert.equal(
      q1(`select status::text from iam.outlet where id = ${lit(setupUnpaired.outletId)}`),
      'setup',
    );
    const actAudits = staffAudits(setupPaired.outletId, 'outlet.activate');
    assert.equal(actAudits.length, 1);
    assert.deepEqual(JSON.parse(actAudits[0][9]), {
      status: 'active',
      trigger: 'iam.staff.create',
    });

    // Operasi staf tidak menulis outbox_event
    assert.equal(outboxCount(), outboxBefore);

    // Append-only platform.audit_log & imutabilitas iam.auth_session sebagai role `app`
    const auditRowId = createAudits[0][0];
    assert.match(
      appQueryErr(
        ID.tenantA,
        `update platform.audit_log set action = 'tampered' where id = ${lit(auditRowId)}`,
      ) ?? '',
      /permission denied/i,
    );
    assert.match(
      appQueryErr(ID.tenantA, `delete from platform.audit_log where id = ${lit(auditRowId)}`) ?? '',
      /permission denied/i,
    );
    assert.match(
      appQueryErr(ID.tenantA, `delete from iam.auth_session where user_id = ${lit(sid)}`) ?? '',
      /permission denied/i,
    );
  });

  test('9. Balapan PATCH paralel deterministik (field berbeda & sama, 0 lost update, rantai audit utuh)', async (t) => {
    if (dbGuard(t, 'kota')) return;

    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'i007-s10-own');
    const targetId = createStaffWithRole(
      ID.tenantA,
      'kasir',
      [ID.outletA],
      `QA RaceBase ${randTag()}`,
    );

    // Balapan 1: field berbeda (displayName || roleCode), dibekukan pada baris iam.user -> 0 lost update
    const nextName = `QA RaceName ${randTag()}`;
    const lock1 = await holdLock(`select 1 from iam."user" where id = ${lit(targetId)} for update`);
    let rA;
    let rB;
    try {
      const pA = call('PATCH', STAFF_ITEM(targetId), {
        auth: ownerA.auth,
        body: { displayName: nextName },
      });
      const pB = call('PATCH', STAFF_ITEM(targetId), {
        auth: ownerA.auth,
        body: { roleCode: 'barista' },
      });
      await waitAppBlocked(2);
      await lock1.release();
      [rA, rB] = await Promise.all([pA, pB]);
    } catch (e) {
      await lock1.release().catch(() => undefined);
      throw e;
    }
    assert.equal(rA.status, 200, rA.text);
    assert.equal(rB.status, 200, rB.text);

    const list1 = await call('GET', STAFF_PATH, { auth: ownerA.auth });
    const after1 = list1.json.staff.find((s) => s.id === targetId);
    assert.equal(after1?.displayName, nextName, 'perubahan displayName tidak boleh hilang');
    assert.equal(after1?.roleCode, 'barista', 'perubahan roleCode tidak boleh hilang');
    assert.equal(staffAudits(targetId, 'iam.staff.update').length, 2);

    // Balapan 2: field sama (displayName V1 || V2) -> keduanya 200, rantai before/after utuh
    const v1 = `QA RaceV1 ${randTag()}`;
    const v2 = `QA RaceV2 ${randTag()}`;
    const lock2 = await holdLock(`select 1 from iam."user" where id = ${lit(targetId)} for update`);
    let s1;
    let s2;
    try {
      const p1 = call('PATCH', STAFF_ITEM(targetId), {
        auth: ownerA.auth,
        body: { displayName: v1 },
      });
      const p2 = call('PATCH', STAFF_ITEM(targetId), {
        auth: ownerA.auth,
        body: { displayName: v2 },
      });
      await waitAppBlocked(2);
      await lock2.release();
      [s1, s2] = await Promise.all([p1, p2]);
    } catch (e) {
      await lock2.release().catch(() => undefined);
      throw e;
    }
    assert.equal(s1.status, 200, s1.text);
    assert.equal(s2.status, 200, s2.text);
    const audits2 = staffAudits(targetId, 'iam.staff.update').slice(-2);
    assert.equal(audits2.length, 2);
    const aFirst = JSON.parse(audits2[0][9]).displayName;
    const bSecond = JSON.parse(audits2[1][8]).displayName;
    const aSecond = JSON.parse(audits2[1][9]).displayName;
    assert.equal(bSecond, aFirst, 'rantai audit before[2] wajib sama dengan after[1]');
    assert.equal(
      q1(`select display_name from iam."user" where id = ${lit(targetId)}`),
      aSecond,
      'nilai DB wajib cocok dengan after audit terakhir',
    );

    // Balapan 3: PATCH nonaktifkan || PUT pin paralel -> tanpa 500/deadlock, state konsisten
    const lock3 = await holdLock(`select 1 from iam."user" where id = ${lit(targetId)} for update`);
    let d1;
    let d2;
    try {
      const p1 = call('PATCH', STAFF_ITEM(targetId), {
        auth: ownerA.auth,
        body: { status: 'disabled' },
      });
      const p2 = call('PUT', STAFF_PIN(targetId), { auth: ownerA.auth, body: { pin: '629418' } });
      await waitAppBlocked(2);
      await lock3.release();
      [d1, d2] = await Promise.all([p1, p2]);
    } catch (e) {
      await lock3.release().catch(() => undefined);
      throw e;
    }
    assert.equal(d1.status, 200, d1.text);
    assert.equal(d2.status, 204, d2.text);
    assert.equal(q1(`select status::text from iam."user" where id = ${lit(targetId)}`), 'disabled');
    assert.ok(!sessionStatuses(targetId).includes('active'));
  });

  test('10. RLS langsung role app (NOBYPASSRLS) pada tabel kelola staf & platform.audit_log', (t) => {
    if (appDbGuard(t, 'kota', 'sinar')) return;

    // Pastikan role `app` bukan superuser & tidak bypass RLS
    const roleFlags = q(
      'select rolsuper::text, rolbypassrls::text from pg_roles where rolname = current_user',
      APP_DB,
    )[0];
    assert.deepEqual(roleFlags, ['false', 'false'], 'role app wajib non-superuser & NOBYPASSRLS');

    const tables = [
      'iam."user"',
      'iam.user_outlet_role',
      'iam.role',
      'iam.auth_session',
      'iam.outlet',
      'platform.audit_log',
    ];

    // Tanpa set_config & dengan ZERO_UUID (3 ejaan) -> 0 baris pada seluruh tabel
    for (const tbl of tables) {
      for (const setting of [undefined, ZERO_UUID, ZERO_UUID.toUpperCase(), `{${ZERO_UUID}}`]) {
        const c = Number(appQuery(setting, `select count(*) from ${tbl}`).at(-1)?.[0] ?? '0');
        assert.equal(c, 0, `${tbl} bocor ${String(c)} baris pada tenant=${String(setting)}`);
      }
    }

    // Konteks A hanya melihat baris A (0 baris B) dan sebaliknya
    for (const tbl of tables) {
      const leakAB = Number(
        appQuery(ID.tenantA, `select count(*) from ${tbl} where tenant_id = ${lit(ID.tenantB)}`).at(
          -1,
        )?.[0] ?? '0',
      );
      const leakBA = Number(
        appQuery(ID.tenantB, `select count(*) from ${tbl} where tenant_id = ${lit(ID.tenantA)}`).at(
          -1,
        )?.[0] ?? '0',
      );
      assert.equal(leakAB, 0, `${tbl}: konteks A melihat baris B`);
      assert.equal(leakBA, 0, `${tbl}: konteks B melihat baris A`);
    }

    // UPDATE & DELETE silang (konteks A menargetkan Dewi B) -> 0 baris terdampak, Dewi utuh
    const dewiBefore = userSnapshot(ID.dewi);
    const updSilang = appQuery(
      ID.tenantA,
      `update iam."user" set display_name = 'RLS_PWN' where id = ${lit(ID.dewi)} returning id`,
    ).slice(1);
    assert.equal(updSilang.length, 0);
    const delSilang = appQuery(
      ID.tenantA,
      `delete from iam.user_outlet_role where user_id = ${lit(ID.dewi)} returning id`,
    ).slice(1);
    assert.equal(delSilang.length, 0);
    assert.deepEqual(userSnapshot(ID.dewi), dewiBefore);

    // INSERT silang (konteks A menyisipkan tenant_id = B) ditolak RLS WITH CHECK
    const roleB = roleIdOf(ID.tenantB, 'kasir');
    for (const sql of [
      `insert into iam."user" (id, tenant_id, display_name) values (${lit(uuidv7())}, ${lit(ID.tenantB)}, 'RLS Leak')`,
      `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id) values (${lit(uuidv7())}, ${lit(ID.tenantB)}, ${lit(ID.dewi)}, ${lit(roleB)}, ${lit(ID.outletB)})`,
      `insert into platform.audit_log (id, tenant_id, action, result, entity_type, entity_id, after) values (${lit(uuidv7())}, ${lit(ID.tenantB)}, 'iam.staff.create', 'ok', 'iam.user', ${lit(ID.dewi)}, '{}'::jsonb)`,
    ]) {
      const err = appQueryErr(ID.tenantA, sql);
      assert.match(err ?? '', /row-level security policy/i, `INSERT silang tidak ditolak: ${sql}`);
    }
  });

  test('11. [QA-I007-01] BR-01-5 Owner "all" terakhir tidak boleh terkunci keluar lewat Owner per-outlet', async (t) => {
    if (dbGuard(t, 'kota')) return;

    // Tenant 2 outlet (outlet1, outlet2) dengan 2 Owner 'all' + 1 Owner terbatas hanya outlet1 (diizinkan POST).
    // Ketika kedua Owner 'all' saling menonaktifkan paralel, lastOwnerGuard menghitung Owner per-outlet sebagai
    // Owner lain sehingga keduanya return 200 -> 0 Owner 'all' tersisa -> outlet2 & rute scope:'tenant' terkunci permanen.
    const iso = createIsolatedTenantWithOwners();
    const own1 = await loginBackoffice(iso.tenantId, iso.owner1, 'i007-q1-o1');
    const own2 = await loginBackoffice(iso.tenantId, iso.owner2, 'i007-q1-o2');

    const scopedOwn = await call('POST', STAFF_PATH, {
      auth: own1.auth,
      body: {
        displayName: `QA ScopedOwn ${randTag()}`,
        roleCode: 'owner',
        outlets: [iso.outlet1],
      },
    });
    const activeAllOwners = () =>
      Number(
        q1(
          `select count(distinct u.id) from iam."user" u
             join iam.user_outlet_role a on a.user_id = u.id and a.outlet_id is null
             join iam.role r on r.id = a.role_id and r.code = 'owner' and r.is_system
            where u.tenant_id = ${lit(iso.tenantId)} and u.status = 'active'`,
        ),
      );

    // Jika endpoint masih mengizinkan membuat Owner terbatas satu outlet, pastikan balapan nonaktif
    // kedua Owner 'all' tidak boleh menghapus Owner 'all' terakhir.
    if (scopedOwn.status === 201) {
      createdUsers.push(scopedOwn.json.id);

      const lock = await holdLock(
        `select pg_advisory_xact_lock(hashtextextended(${lit(`iam.owner-guard:${iso.tenantId}`)}, 0))`,
      );
      let b1;
      let b2;
      try {
        const p1 = call('PATCH', STAFF_ITEM(iso.owner2), {
          auth: own1.auth,
          body: { status: 'disabled' },
        });
        const p2 = call('PATCH', STAFF_ITEM(iso.owner1), {
          auth: own2.auth,
          body: { status: 'disabled' },
        });
        await waitAppBlocked(2);
        await lock.release();
        [b1, b2] = await Promise.all([p1, p2]);
      } catch (e) {
        await lock.release().catch(() => undefined);
        throw e;
      }

      assert.ok(
        activeAllOwners() >= 1,
        `[QA-I007-01] tenant kehilangan seluruh Owner 'all' (status=[${String(b1.status)}, ${String(b2.status)}], activeAllOwners=${String(activeAllOwners())}); hanya Owner terbatas outlet1 tersisa`,
      );
    } else {
      assert.ok(
        [400, 422].includes(scopedOwn.status),
        `status tak terduga saat membuat Owner per-outlet: ${String(scopedOwn.status)} ${scopedOwn.text}`,
      );
    }
  });

  test('12. [QA-I007-02] Eskalasi cakupan vertikal: Owner per-outlet (tanpa outlet_id NULL) tidak boleh memberi penugasan "all"', async (t) => {
    if (dbGuard(t, 'kota')) return;

    // Tenant 2 outlet: LocalOwner memegang role owner di [outlet1, outlet2] TANPA outlet_id NULL
    // (per CORE_IAM-010 hasAllTenantWide = false -> tidak memiliki hak scope:'tenant').
    const iso = createIsolatedTenantWithOwners();
    const localOwnerId = createStaffWithRole(
      iso.tenantId,
      'owner',
      [iso.outlet1, iso.outlet2],
      `QA LocalOwn ${randTag()}`,
    );
    const localOwner = await loginBackoffice(iso.tenantId, localOwnerId, 'i007-locown');
    const kasirId = createStaffWithRole(
      iso.tenantId,
      'kasir',
      [iso.outlet1],
      `QA LocalKasir ${randTag()}`,
    );

    const postAll = await call('POST', STAFF_PATH, {
      auth: localOwner.auth,
      body: { displayName: `QA EscAll ${randTag()}`, roleCode: 'owner', outlets: 'all' },
    });
    if (postAll.status === 201 && postAll.json?.id) createdUsers.push(postAll.json.id);
    assertApiError(postAll, 403, 'FORBIDDEN');

    const patchAll = await call('PATCH', STAFF_ITEM(kasirId), {
      auth: localOwner.auth,
      body: { outlets: 'all' },
    });
    assertApiError(patchAll, 403, 'FORBIDDEN');
  });

  test('13. [QA-I007-03] Audit ubah peran tidak mencatat diff outlets palsu saat urutan outlets sama dibalik', async (t) => {
    if (dbGuard(t, 'kota')) return;

    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'i007-q3-own');
    const sortedPair = [ID.outletA, ID.outletAKmg].sort();
    const revPair = [...sortedPair].reverse();
    const st = await call('POST', STAFF_PATH, {
      auth: ownerA.auth,
      body: { displayName: `QA SortAud ${randTag()}`, roleCode: 'kasir', outlets: sortedPair },
    });
    assert.equal(st.status, 201, st.text);
    const sid = st.json.id;
    createdUsers.push(sid);

    const roleOnlyRev = await call('PATCH', STAFF_ITEM(sid), {
      auth: ownerA.auth,
      body: { roleCode: 'barista', outlets: revPair },
    });
    assert.equal(roleOnlyRev.status, 200, roleOnlyRev.text);
    const updAudits = staffAudits(sid, 'iam.staff.update');
    assert.equal(updAudits.length, 1);
    const afterJson = JSON.parse(updAudits[0][9]);
    assert.equal(afterJson.roleCode, 'barista');
    assert.equal(
      afterJson.outlets,
      undefined,
      `[QA-I007-03] audit mencatat perubahan outlets palsu saat urutan dibalik: ${updAudits[0][9]}`,
    );
  });
});
