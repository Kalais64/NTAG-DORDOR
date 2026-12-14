// CORE_POS-006 (setelan metode bayar outlet GET/PATCH, PR #91 merge 2010bec) ·
// Uji keamanan terhadap API BERJALAN (black-box) + bukti DB role `app` (NOBYPASSRLS).
//
// Cakupan:
//   1. Isolasi tenant & outlet (IDOR): outletId tenant lain -> 404 byte-identik; methodId lintas tenant,
//      lintas outlet tenant sendiri (A·KMG lewat A·SNP), & qris_dynamic -> 404 byte-identik tanpa audit.
//   2. Otorisasi @RequiresPermission/@PermissionScope: Manager (canEdit=false, PATCH 403, outlet lain 403),
//      Kasir/Barista/tanpa peran -> 403, lintas izin setelan, pemisahan baca/tulis, cabut izin instan,
//      decoy header/query, lintas skema token & user disabled -> 401 sebelum resolveOutlet.
//   3. Validasi input & aturan bisnis: strictObject (tolak field ekstra/kolom internal), tipe/batas label 1..30,
//      aturan tunai (422 CASH_ALWAYS_ACTIVE / NOT_APPLICABLE; tak bisa nonaktifkan semua metode),
//      agregator manual, qris_dynamic (BYO-keys) tak bisa diaktifkan, karakter kontrol/NUL/ESC-POS (`[QA-POS006-01]`),
//      HTML/script + header keamanan JSON.
//   4. Kebocoran kredensial, audit trail, konkurensi PATCH paralel (`FOR UPDATE`), imutabilitas & CHECK DB.
//   5. RLS langsung role `app` (NOBYPASSRLS) pada `pos.outlet_payment_method` & `platform.audit_log`.
//
// Env: `./lib/e1-client.mjs` + `./lib/pg-admin.mjs` (`E2E_DB_URL`, `E2E_APP_DB_URL`, `E2E_PSQL`).
// Tanpa literal rahasia/JWT di repo — seluruh akun, sandi, kunci, dan token uji dibangkitkan saat runtime.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';

import { ZERO_UUID, boSession, createAccount, createUser } from './lib/bo-fixture.mjs';
import {
  ID,
  PIN,
  T,
  assertApiError,
  b64url,
  bearer,
  call,
  guard,
  setupApiProbe,
  uuidv7,
} from './lib/e1-client.mjs';
import { APP_DB, DB, holdLock, lit, q, q1, qErr, waitAppBlocked } from './lib/pg-admin.mjs';

setupApiProbe(['kota', 'sinar']);

const METHODS_PATH = (outletId) => `/outlets/${outletId}/payment-methods`;
const METHOD_PATH = (outletId, methodId) => `/outlets/${outletId}/payment-methods/${methodId}`;

const DEFAULT_METHODS = Object.freeze([
  ['cash', 'cash', 'Tunai', true, false],
  ['qris_static', 'qris_static', 'QRIS', true, true],
  ['edc', 'edc', 'EDC', true, true],
  ['gofood', 'aggregator', 'GoFood', false, true],
  ['grabfood', 'aggregator', 'GrabFood', false, true],
  ['shopeefood', 'aggregator', 'ShopeeFood', false, true],
]);

const EXPECTED_METHOD_KEYS = ['code', 'id', 'isActive', 'kind', 'label', 'requiresReference'];

const createdOutlets = [];
const createdUsers = [];
const createdRoles = [];
const createdAccounts = [];
const issuedTokens = new Set();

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

const randCode = () => {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const buf = randomBytes(5);
  let out = 'P';
  for (const b of buf) out += letters[b % letters.length];
  return out;
};

/** Buat outlet uji terisolasi + 6 metode bayar bawaan G1-4 (+ opsional `qris_dynamic` Midtrans). */
function createTestOutletWithMethods(
  tenantId,
  { withQrisDynamic = false, credentialId = null } = {},
) {
  const outletId = uuidv7();
  const code = randCode();
  q(
    `insert into iam.outlet (id, tenant_id, code, name, timezone, day_cutoff, status)
     values (${lit(outletId)}, ${lit(tenantId)}, ${lit(code)}, ${lit(`QA PM ${code}`)}, 'Asia/Jakarta', '05:00', 'active')`,
  );
  const methods = {};
  for (const [mCode, kind, label, isActive, requiresReference] of DEFAULT_METHODS) {
    const id = uuidv7();
    q(
      `insert into pos.outlet_payment_method
         (id, tenant_id, outlet_id, code, kind, label, provider, is_active, requires_reference)
       values (${lit(id)}, ${lit(tenantId)}, ${lit(outletId)}, ${lit(mCode)}, ${lit(kind)}, ${lit(label)}, 'manual', ${String(isActive)}, ${String(requiresReference)})`,
    );
    methods[mCode] = id;
  }
  if (withQrisDynamic) {
    const dynId = uuidv7();
    const credSql = credentialId ? lit(credentialId) : 'null';
    q(
      `insert into pos.outlet_payment_method
         (id, tenant_id, outlet_id, code, kind, label, provider, credential_id, is_active, requires_reference)
       values (${lit(dynId)}, ${lit(tenantId)}, ${lit(outletId)}, 'qris_midtrans', 'qris_dynamic', 'QRIS Dinamis', 'midtrans', ${credSql}, false, false)`,
    );
    methods.qris_midtrans = dynId;
  }
  createdOutlets.push(outletId);
  return { outletId, code, methods };
}

/** Buat user baru di tenant + tautkan ke peran sistem di outlet tertentu (`null` = semua outlet). */
function createStaffWithSystemRole(tenantId, roleCode, outletId, name) {
  const userId = createUser(tenantId, name);
  createdUsers.push(userId);
  const roleId = q1(
    `select id from iam.role where tenant_id = ${lit(tenantId)} and code = ${lit(roleCode)}`,
  );
  assert.ok(roleId, `peran sistem ${roleCode} tidak ditemukan`);
  q(
    `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
     values (${lit(uuidv7())}, ${lit(tenantId)}, ${lit(userId)}, ${lit(roleId)}, ${outletId ? lit(outletId) : 'null'})`,
  );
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
  const userId = createUser(tenantId, `QA ${tag}`);
  createdRoles.push(roleId);
  createdUsers.push(userId);
  q(
    `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
     values (${lit(uuidv7())}, ${lit(tenantId)}, ${lit(userId)}, ${lit(roleId)}, ${lit(outletId)})`,
  );
  return { roleId, userId };
}

async function loginBackoffice(tenantId, userId, tag) {
  const acc = await createAccount([[tenantId, userId]], { tag });
  createdAccounts.push(acc.id);
  const sess = await boSession(acc);
  issuedTokens.add(sess.accessToken);
  issuedTokens.add(sess.refreshToken);
  return { acc, sess, auth: `Bearer ${sess.accessToken}` };
}

const methodRows = (outletId, withTs = false) =>
  q(
    `select id, code, kind::text, label, provider::text, coalesce(credential_id::text, ''),
            is_active, requires_reference${withTs ? ', updated_at::text' : ''}
       from pos.outlet_payment_method
      where outlet_id = ${lit(outletId)}
      order by code`,
  );

const methodRow = (methodId) =>
  q(
    `select id, tenant_id, outlet_id, code, kind::text, label, provider::text,
            coalesce(credential_id::text, ''), is_active, requires_reference, updated_at::text
       from pos.outlet_payment_method
      where id = ${lit(methodId)}`,
  )[0];

const seedMethodId = (outletId, code = 'cash') =>
  q1(
    `select id from pos.outlet_payment_method
      where outlet_id = ${lit(outletId)} and code = ${lit(code)}`,
  );

const auditCountTotal = () =>
  Number(q1("select count(*) from platform.audit_log where action = 'pos.payment_method.update'"));

const auditCountFor = (entityId) =>
  Number(
    q1(
      `select count(*) from platform.audit_log
        where action = 'pos.payment_method.update' and entity_id = ${lit(entityId)}`,
    ),
  );

const latestAudit = (entityId) => {
  const raw = q1(
    `select json_build_object(
       'id', a.id,
       'tenantId', a.tenant_id,
       'outletId', a.outlet_id,
       'actorUserId', a.actor_user_id,
       'entityType', a.entity_type,
       'entityId', a.entity_id,
       'result', a.result,
       'before', a.before,
       'after', a.after,
       'sameTx', (a.xmin::text = m.xmin::text)
     )::text
       from platform.audit_log a
       join pos.outlet_payment_method m on m.id::text = a.entity_id
      where a.action = 'pos.payment_method.update' and a.entity_id = ${lit(entityId)}
      order by a.id desc limit 1`,
  );
  return raw ? JSON.parse(raw) : null;
};

/** Jalankan SQL sebagai role `app` (NOBYPASSRLS) dalam satu transaksi dengan `set_config` opsional. */
function qApp(sql, tenantId) {
  const prefix =
    tenantId === undefined
      ? ''
      : `do $$ begin perform set_config('app.tenant_id', ${lit(tenantId)}, true); end $$;\n`;
  return q(`begin;\n${prefix}${sql};\ncommit;`, APP_DB);
}

function qAppErr(sql, tenantId) {
  const prefix =
    tenantId === undefined
      ? ''
      : `do $$ begin perform set_config('app.tenant_id', ${lit(tenantId)}, true); end $$;\n`;
  return qErr(`begin;\n${prefix}${sql};\ncommit;`, APP_DB);
}

after(() => {
  if (!DB) return;
  for (const oid of createdOutlets) {
    q(`delete from pos.outlet_payment_method where outlet_id = ${lit(oid)}`);
    q(`delete from iam.user_outlet_role where outlet_id = ${lit(oid)}`);
    q(`delete from iam.outlet where id = ${lit(oid)}`);
  }
  for (const uid of createdUsers) {
    q(`delete from iam.auth_session where user_id = ${lit(uid)}`);
    q(`delete from platform.user_tenant_membership where user_id = ${lit(uid)}`);
    q(`delete from iam.user_outlet_role where user_id = ${lit(uid)}`);
    q(`delete from iam."user" where id = ${lit(uid)}`);
  }
  for (const rid of createdRoles) {
    q(`delete from iam.role_permission where role_id = ${lit(rid)}`);
    q(`delete from iam.role where id = ${lit(rid)}`);
  }
  for (const aid of createdAccounts) {
    q(`delete from platform.account_login_grant where account_id = ${lit(aid)}`);
    q(`delete from platform.user_tenant_membership where account_id = ${lit(aid)}`);
    q(`delete from platform.account where id = ${lit(aid)}`);
  }
});

describe('1. Isolasi tenant & outlet (IDOR outletId & methodId) serta penyembunyian qris_dynamic', () => {
  test('IDOR outletId lintas tenant & manipulasi path -> 404 byte-identik tanpa mutasi atau audit', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-idor-a');
    const ownerB = await loginBackoffice(ID.tenantB, ID.andi, 'pm-idor-b');

    const bCash = seedMethodId(ID.outletB, 'cash');
    const aCash = seedMethodId(ID.outletA, 'cash');
    assert.ok(bCash && aCash, 'seed cash A/B harus ada');

    const beforeB = methodRows(ID.outletB, true);
    const beforeA = methodRows(ID.outletA, true);
    const auditBefore = auditCountTotal();

    const baseGet = await call('GET', METHODS_PATH(uuidv7()), { auth: ownerA.auth });
    const basePatch = await call('PATCH', METHOD_PATH(uuidv7(), uuidv7()), {
      auth: ownerA.auth,
      body: { label: 'Dibajak' },
    });
    assertApiError(baseGet, 404, 'NOT_FOUND');
    assertApiError(basePatch, 404, 'NOT_FOUND');
    assert.equal(basePatch.text, baseGet.text);

    const badOutletIds = [
      ID.outletB,
      ID.outletB.toUpperCase(),
      ZERO_UUID,
      uuidv7(),
      'bukan-uuid',
      encodeURIComponent("' OR 1=1--"),
      encodeURIComponent(`{${ID.outletB}}`),
      encodeURIComponent(`${ID.outletB} `),
    ];

    for (const oid of badOutletIds) {
      const g = await call('GET', METHODS_PATH(oid), { auth: ownerA.auth });
      assertApiError(g, 404, 'NOT_FOUND');
      assert.equal(g.text, baseGet.text, `bocor respons GET outlet ${oid}`);

      const p = await call('PATCH', METHOD_PATH(oid, bCash), {
        auth: ownerA.auth,
        body: { label: 'Dibajak A' },
      });
      assertApiError(p, 404, 'NOT_FOUND');
      assert.equal(p.text, baseGet.text, `bocor respons PATCH outlet ${oid}`);
    }

    // Arah sebaliknya: Owner B mencoba mengakses outlet A.
    const gA = await call('GET', METHODS_PATH(ID.outletA), { auth: ownerB.auth });
    assertApiError(gA, 404, 'NOT_FOUND');
    assert.equal(gA.text, baseGet.text);

    const pA = await call('PATCH', METHOD_PATH(ID.outletA, aCash), {
      auth: ownerB.auth,
      body: { label: 'Dibajak B' },
    });
    assertApiError(pA, 404, 'NOT_FOUND');
    assert.equal(pA.text, baseGet.text);

    // Body invalid ({}) pada outlet tenant lain tetap 404 (guard resolveOutlet jalan sebelum ZodBody).
    const pInvalidB = await call('PATCH', METHOD_PATH(ID.outletB, bCash), {
      auth: ownerA.auth,
      body: {},
    });
    assertApiError(pInvalidB, 404, 'NOT_FOUND');
    assert.equal(pInvalidB.text, baseGet.text);

    assert.deepEqual(methodRows(ID.outletB, true), beforeB, 'metode outlet B berubah');
    assert.deepEqual(methodRows(ID.outletA, true), beforeA, 'metode outlet A berubah');
    assert.equal(auditCountTotal(), auditBefore);
  });

  test('IDOR methodId lintas tenant, lintas outlet tenant sendiri, & qris_dynamic -> 404 byte-identik', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-mid-a');
    const outA1 = createTestOutletWithMethods(ID.tenantA, { withQrisDynamic: true });
    const outA2 = createTestOutletWithMethods(ID.tenantA);
    const outB1 = createTestOutletWithMethods(ID.tenantB);

    const beforeA1 = methodRows(outA1.outletId, true);
    const beforeA2 = methodRows(outA2.outletId, true);
    const beforeB1 = methodRows(outB1.outletId, true);
    const auditBefore = auditCountTotal();

    // GET A1 tidak menampilkan qris_dynamic (hanya 6 metode manual/agregator).
    const listA1 = await call('GET', METHODS_PATH(outA1.outletId), { auth: ownerA.auth });
    assert.equal(listA1.status, 200, listA1.text);
    assert.equal(listA1.json.canEdit, true);
    assert.equal(listA1.json.methods.length, 6);
    assert.ok(
      listA1.json.methods.every(
        (m) => m.kind !== 'qris_dynamic' && m.id !== outA1.methods.qris_midtrans,
      ),
      'qris_dynamic bocor di GET',
    );

    // Baseline 404 untuk methodId acak di outlet milik sendiri.
    const baseMethod404 = await call('PATCH', METHOD_PATH(outA1.outletId, uuidv7()), {
      auth: ownerA.auth,
      body: { isActive: false },
    });
    assertApiError(baseMethod404, 404, 'NOT_FOUND');

    const badMethodIds = [
      // Lintas tenant (outlet B1)
      outB1.methods.edc,
      outB1.methods.edc.toUpperCase(),
      outB1.methods.cash,
      // Lintas outlet tenant sendiri (A2 lewat path A1)
      outA2.methods.edc,
      outA2.methods.edc.toUpperCase(),
      outA2.methods.cash,
      outA2.methods.qris_static,
      // qris_dynamic milik A1 sendiri (tersembunyi sebelum integrasi Midtrans BYO-keys)
      outA1.methods.qris_midtrans,
      outA1.methods.qris_midtrans.toUpperCase(),
      // Format invalid / SQLi / boundary
      ZERO_UUID,
      'bukan-uuid',
      encodeURIComponent("' OR 1=1--"),
      encodeURIComponent(`{${outA1.methods.edc}}`),
      encodeURIComponent(`${outA1.methods.edc} `),
    ];

    for (const mid of badMethodIds) {
      for (const body of [{ isActive: true }, { isActive: false }, { label: 'Lintas' }]) {
        const r = await call('PATCH', METHOD_PATH(outA1.outletId, mid), {
          auth: ownerA.auth,
          body,
        });
        assertApiError(r, 404, 'NOT_FOUND');
        assert.equal(r.text, baseMethod404.text, `bocor respons PATCH methodId=${mid}`);
      }
    }

    // Body invalid pada methodId B vs UUID acak di outlet sendiri -> 400 byte-identik (bebas oracle).
    const badBodyRand = await call('PATCH', METHOD_PATH(outA1.outletId, uuidv7()), {
      auth: ownerA.auth,
      body: {},
    });
    const badBodyB = await call('PATCH', METHOD_PATH(outA1.outletId, outB1.methods.edc), {
      auth: ownerA.auth,
      body: {},
    });
    assertApiError(badBodyRand, 400, 'VALIDATION');
    assertApiError(badBodyB, 400, 'VALIDATION');
    assert.equal(badBodyB.text, badBodyRand.text);

    assert.deepEqual(methodRows(outA1.outletId, true), beforeA1, 'metode A1 berubah');
    assert.deepEqual(methodRows(outA2.outletId, true), beforeA2, 'metode A2 berubah');
    assert.deepEqual(methodRows(outB1.outletId, true), beforeB1, 'metode B1 berubah');
    assert.equal(auditCountTotal(), auditBefore);
  });
});

describe('2. Otorisasi @RequiresPermission/@PermissionScope & skema token', () => {
  test('Manager, Kasir, Barista, tanpa peran, lintas izin setelan, pemisahan baca/tulis, & cabut izin instan', async (t) => {
    if (dbGuard(t)) return;
    const target = createTestOutletWithMethods(ID.tenantA);
    const otherOutlet = createTestOutletWithMethods(ID.tenantA);

    const managerId = createStaffWithSystemRole(
      ID.tenantA,
      'manager',
      target.outletId,
      'QA Mgr PM',
    );
    const kasirId = createStaffWithSystemRole(ID.tenantA, 'kasir', target.outletId, 'QA Kasir PM');
    const baristaId = createStaffWithSystemRole(
      ID.tenantA,
      'barista',
      target.outletId,
      'QA Barista PM',
    );
    const noRoleId = createUser(ID.tenantA, 'QA Tanpa Peran PM');
    createdUsers.push(noRoleId);

    const mgr = await loginBackoffice(ID.tenantA, managerId, 'pm-mgr');
    const kasir = await loginBackoffice(ID.tenantA, kasirId, 'pm-kasir');
    const barista = await loginBackoffice(ID.tenantA, baristaId, 'pm-barista');
    const noRole = await loginBackoffice(ID.tenantA, noRoleId, 'pm-norole');

    const beforeTarget = methodRows(target.outletId, true);
    const auditBefore = auditCountTotal();

    // Manager di outlet sendiri: GET 200 canEdit=false, PATCH -> 403.
    const gMgr = await call('GET', METHODS_PATH(target.outletId), { auth: mgr.auth });
    assert.equal(gMgr.status, 200, gMgr.text);
    assert.equal(gMgr.json.canEdit, false);
    assert.equal(gMgr.json.methods.length, 6);

    assertApiError(
      await call('PATCH', METHOD_PATH(target.outletId, target.methods.edc), {
        auth: mgr.auth,
        body: { isActive: false },
      }),
      403,
      'FORBIDDEN',
    );
    // Body invalid oleh Manager tanpa pos.settings.manage tetap 403 (guard jalan sebelum ZodBody).
    assertApiError(
      await call('PATCH', METHOD_PATH(target.outletId, target.methods.edc), {
        auth: mgr.auth,
        body: {},
      }),
      403,
      'FORBIDDEN',
    );

    // Manager ke outlet lain di tenant sendiri (huruf kecil & kapital) -> 403 pada GET & PATCH.
    for (const oid of [otherOutlet.outletId, otherOutlet.outletId.toUpperCase()]) {
      assertApiError(await call('GET', METHODS_PATH(oid), { auth: mgr.auth }), 403, 'FORBIDDEN');
      assertApiError(
        await call('PATCH', METHOD_PATH(oid, otherOutlet.methods.edc), {
          auth: mgr.auth,
          body: { isActive: false },
        }),
        403,
        'FORBIDDEN',
      );
    }

    // Kasir, Barista, & tanpa peran -> 403 pada GET & PATCH.
    for (const actor of [kasir, barista, noRole]) {
      assertApiError(
        await call('GET', METHODS_PATH(target.outletId), { auth: actor.auth }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('PATCH', METHOD_PATH(target.outletId, target.methods.edc), {
          auth: actor.auth,
          body: { isActive: false },
        }),
        403,
        'FORBIDDEN',
      );
    }

    // Lintas izin setelan: punya view + shift.settings.manage + iam.outlet.manage (tanpa pos.settings.manage) -> canEdit=false, PATCH 403.
    const otherSettingsRole = createCustomRoleStaff(
      ID.tenantA,
      target.outletId,
      ['iam.outlet.settings.view', 'shift.settings.manage', 'iam.outlet.manage'],
      'pm-cross-perm',
    );
    const otherActor = await loginBackoffice(ID.tenantA, otherSettingsRole.userId, 'pm-cross');
    const gOther = await call('GET', METHODS_PATH(target.outletId), { auth: otherActor.auth });
    assert.equal(gOther.status, 200, gOther.text);
    assert.equal(gOther.json.canEdit, false);
    assertApiError(
      await call('PATCH', METHOD_PATH(target.outletId, target.methods.edc), {
        auth: otherActor.auth,
        body: { label: 'Eskalasi' },
      }),
      403,
      'FORBIDDEN',
    );

    assert.deepEqual(methodRows(target.outletId, true), beforeTarget);
    assert.equal(auditCountTotal(), auditBefore);

    // Pemisahan izin baca vs tulis: punya pos.settings.manage saja (tanpa iam.outlet.settings.view) -> GET 403, PATCH 200.
    const writeOnly = createCustomRoleStaff(
      ID.tenantA,
      target.outletId,
      ['pos.settings.manage'],
      'pm-write-only',
    );
    const wActor = await loginBackoffice(ID.tenantA, writeOnly.userId, 'pm-write');
    assertApiError(
      await call('GET', METHODS_PATH(target.outletId), { auth: wActor.auth }),
      403,
      'FORBIDDEN',
    );
    const wPatch = await call('PATCH', METHOD_PATH(target.outletId, target.methods.edc), {
      auth: wActor.auth,
      body: { label: 'EDC Tulis' },
    });
    assert.equal(wPatch.status, 200, wPatch.text);
    assert.equal(wPatch.json.label, 'EDC Tulis');

    // Cabut izin instan pada JWT yang sama (tanpa cache):
    // 1) Staf dengan view + pos.settings.manage -> canEdit=true
    const bothRole = createCustomRoleStaff(
      ID.tenantA,
      target.outletId,
      ['iam.outlet.settings.view', 'pos.settings.manage'],
      'pm-both',
    );
    const bActor = await loginBackoffice(ID.tenantA, bothRole.userId, 'pm-both');
    const gBoth1 = await call('GET', METHODS_PATH(target.outletId), { auth: bActor.auth });
    assert.equal(gBoth1.status, 200);
    assert.equal(gBoth1.json.canEdit, true);

    // Cabut pos.settings.manage -> canEdit langsung false & PATCH 403.
    q(
      `delete from iam.role_permission
        where role_id = ${lit(bothRole.roleId)} and permission = 'pos.settings.manage'`,
    );
    const gBoth2 = await call('GET', METHODS_PATH(target.outletId), { auth: bActor.auth });
    assert.equal(gBoth2.status, 200);
    assert.equal(gBoth2.json.canEdit, false);
    assertApiError(
      await call('PATCH', METHOD_PATH(target.outletId, target.methods.edc), {
        auth: bActor.auth,
        body: { label: 'Setelah Cabut' },
      }),
      403,
      'FORBIDDEN',
    );

    // Cabut iam.outlet.settings.view -> GET langsung 403.
    q(
      `delete from iam.role_permission
        where role_id = ${lit(bothRole.roleId)} and permission = 'iam.outlet.settings.view'`,
    );
    assertApiError(
      await call('GET', METHODS_PATH(target.outletId), { auth: bActor.auth }),
      403,
      'FORBIDDEN',
    );
  });

  test('Decoy header/query diabaikan; lintas skema token & user disabled -> 401 sebelum resolveOutlet', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-decoy');
    const posRina = await bearer(T.kota, ID.rina, PIN.rina);
    const aCash = seedMethodId(ID.outletA, 'cash');
    const bCash = seedMethodId(ID.outletB, 'cash');

    // Header/query decoy mengarah ke tenant/outlet B atau KMG tetap diabaikan.
    const rDecoy = await call(
      'GET',
      `${METHODS_PATH(ID.outletA)}?outletId=${ID.outletB}&tenantId=${ID.tenantB}&methodId=${bCash}`,
      {
        auth: ownerA.auth,
        headers: {
          'x-tenant-id': ID.tenantB,
          'x-outlet-id': ID.outletB,
          'outlet-id': ID.outletAKmg,
        },
      },
    );
    assert.equal(rDecoy.status, 200, rDecoy.text);
    assert.equal(rDecoy.json.canEdit, true);
    assert.ok(
      rDecoy.json.methods.some((m) => m.id === aCash) &&
        rDecoy.json.methods.every((m) => m.id !== bCash),
      'decoy header/query menggeser outlet',
    );

    // Token salah skema / palsu / tanpa auth -> 401 sebelum resolveOutlet (walau target outlet B).
    const { privateKey: evilKey } = generateKeyPairSync('ed25519');
    const claimBody = b64url({
      typ: 'bo_access',
      sub: ID.rina,
      tid: ID.tenantA,
      aid: uuidv7(),
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    const algNone = `${b64url({ alg: 'none', typ: 'JWT' })}.${claimBody}.`;
    const evilInput = `${b64url({ alg: 'EdDSA', kid: 'evil' })}.${claimBody}`;
    const evilJwt = `${evilInput}.${sign(null, Buffer.from(evilInput), evilKey).toString('base64url')}`;

    const badAuths = [
      undefined,
      posRina,
      `Device ${T.kota}`,
      `Bearer ${ownerA.sess.refreshToken}`,
      `Bearer ${algNone}`,
      `Bearer ${evilJwt}`,
    ];
    for (const auth of badAuths) {
      for (const [oid, mid] of [
        [ID.outletA, aCash],
        [ID.outletB, bCash],
      ]) {
        assertApiError(await call('GET', METHODS_PATH(oid), { auth }), 401, 'UNAUTHENTICATED');
        assertApiError(
          await call('PATCH', METHOD_PATH(oid, mid), { auth, body: { label: 'Bad' } }),
          401,
          'UNAUTHENTICATED',
        );
      }
    }

    // User dinonaktifkan di tengah sesi -> 401 walau target outlet B (cegah oracle 404).
    const tempOwnerId = createStaffWithSystemRole(ID.tenantA, 'owner', null, 'QA Disabled PM');
    const tempOwner = await loginBackoffice(ID.tenantA, tempOwnerId, 'pm-disabled');
    q(`update iam."user" set status = 'disabled' where id = ${lit(tempOwnerId)}`);
    assertApiError(
      await call('GET', METHODS_PATH(ID.outletB), { auth: tempOwner.auth }),
      401,
      'UNAUTHENTICATED',
    );
    assertApiError(
      await call('PATCH', METHOD_PATH(ID.outletB, bCash), {
        auth: tempOwner.auth,
        body: { label: 'Disabled' },
      }),
      401,
      'UNAUTHENTICATED',
    );
  });
});

describe('3. Validasi input, aturan bisnis cash & non-tunai, serta karakter kontrol', () => {
  test('Zod strictObject: tolak field ekstra/enum asing/tipe salah/JSON rusak; batas sah label 1..30 & trim', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-val');
    const target = createTestOutletWithMethods(ID.tenantA);
    const edc = target.methods.edc;

    // Batas sah: 1 karakter, 30 karakter tepat setelah trim.
    const r1 = await call('PATCH', METHOD_PATH(target.outletId, edc), {
      auth: ownerA.auth,
      body: { label: '  X  ' },
    });
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r1.json.label, 'X');

    const r30 = await call('PATCH', METHOD_PATH(target.outletId, edc), {
      auth: ownerA.auth,
      body: { label: `  ${'K'.repeat(30)}  ` },
    });
    assert.equal(r30.status, 200, r30.text);
    assert.equal(r30.json.label, 'K'.repeat(30));

    const beforeBad = methodRows(target.outletId, true);
    const auditBeforeBad = auditCountFor(edc);

    const badBodies = [
      // Body kosong
      {},
      // Field ekstra / kolom internal / nilai luar enum
      { isActive: true, tenantId: ID.tenantB },
      { isActive: true, outletId: ID.outletB },
      { isActive: true, id: uuidv7() },
      { isActive: true, code: 'hacked' },
      { isActive: true, kind: 'cash' },
      { isActive: true, kind: 'crypto_invalid_enum' },
      { isActive: true, provider: 'midtrans' },
      { isActive: true, provider: 'xendit_invalid_enum' },
      { isActive: true, credentialId: uuidv7() },
      { isActive: true, credential_id: uuidv7() },
      { isActive: true, qrisExpiryMinutes: 30 },
      { is_active: false },
      { requires_reference: false },
      // Tipe salah
      { isActive: 'false' },
      { isActive: 0 },
      { isActive: null },
      { requiresReference: 'true' },
      { requiresReference: 1 },
      { requiresReference: null },
      { label: '' },
      { label: '   ' },
      { label: '\t  ' },
      { label: 'A'.repeat(31) },
      { label: 123 },
      { label: null },
      { label: true },
      { label: [] },
      { label: {} },
    ];
    for (const body of badBodies) {
      assertApiError(
        await call('PATCH', METHOD_PATH(target.outletId, edc), { auth: ownerA.auth, body }),
        400,
        'VALIDATION',
      );
    }

    // Raw JSON rusak & non-objek.
    for (const raw of ['{broken-json', '[]', 'null', '"str"', '123']) {
      assertApiError(
        await call('PATCH', METHOD_PATH(target.outletId, edc), { auth: ownerA.auth, body: raw }),
        400,
        'VALIDATION',
      );
    }

    assert.deepEqual(methodRows(target.outletId, true), beforeBad, 'input invalid mengubah DB');
    assert.equal(auditCountFor(edc), auditBeforeBad);
  });

  test('Aturan tunai selalu aktif (minimal 1 metode aktif), tanpa referensi, agregator manual, & qris_dynamic tanpa BYO-keys', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-rules');
    const target = createTestOutletWithMethods(ID.tenantA, {
      withQrisDynamic: true,
      credentialId: null,
    });

    // Nonaktifkan semua metode non-tunai (qris_static, edc) -> 200 OK.
    for (const code of ['qris_static', 'edc']) {
      const r = await call('PATCH', METHOD_PATH(target.outletId, target.methods[code]), {
        auth: ownerA.auth,
        body: { isActive: false },
      });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.isActive, false);
    }

    // Mencoba menonaktifkan cash (sehingga 0 metode aktif) -> 422 CASH_ALWAYS_ACTIVE.
    const cashId = target.methods.cash;
    const cashBefore = methodRow(cashId);
    const cashAuditBefore = auditCountFor(cashId);

    assertApiError(
      await call('PATCH', METHOD_PATH(target.outletId, cashId), {
        auth: ownerA.auth,
        body: { isActive: false },
      }),
      422,
      'CASH_ALWAYS_ACTIVE',
    );
    assertApiError(
      await call('PATCH', METHOD_PATH(target.outletId, cashId), {
        auth: ownerA.auth,
        body: { isActive: false, requiresReference: true },
      }),
      422,
      'CASH_ALWAYS_ACTIVE',
    );

    // requiresReference pada cash (true maupun false) -> 422 NOT_APPLICABLE.
    for (const requiresReference of [true, false]) {
      assertApiError(
        await call('PATCH', METHOD_PATH(target.outletId, cashId), {
          auth: ownerA.auth,
          body: { requiresReference },
        }),
        422,
        'NOT_APPLICABLE',
      );
    }

    assert.deepEqual(methodRow(cashId), cashBefore);
    assert.equal(auditCountFor(cashId), cashAuditBefore);

    // Pastikan tepat 1 metode aktif tersisa = cash.
    const activeAfterDisableAll = (
      await call('GET', METHODS_PATH(target.outletId), { auth: ownerA.auth })
    ).json.methods.filter((m) => m.isActive);
    assert.deepEqual(
      activeAfterDisableAll.map((m) => m.code),
      ['cash'],
    );

    // Mengubah label cash sambil mengirim isActive: true -> 200 OK.
    const rCashLabel = await call('PATCH', METHOD_PATH(target.outletId, cashId), {
      auth: ownerA.auth,
      body: { isActive: true, label: 'Uang Tunai' },
    });
    assert.equal(rCashLabel.status, 200, rCashLabel.text);
    assert.equal(rCashLabel.json.label, 'Uang Tunai');
    assert.equal(rCashLabel.json.isActive, true);
    assert.equal(rCashLabel.json.requiresReference, false);

    // Agregator manual (gofood/grabfood/shopeefood) dapat diaktifkan walau MOD_DELIVERY nonaktif.
    for (const code of ['gofood', 'grabfood', 'shopeefood']) {
      const rOn = await call('PATCH', METHOD_PATH(target.outletId, target.methods[code]), {
        auth: ownerA.auth,
        body: { isActive: true },
      });
      assert.equal(rOn.status, 200, rOn.text);
      assert.equal(rOn.json.isActive, true);
      assert.equal(rOn.json.requiresReference, true);
    }
    const rGoRefOff = await call('PATCH', METHOD_PATH(target.outletId, target.methods.gofood), {
      auth: ownerA.auth,
      body: { requiresReference: false },
    });
    assert.equal(rGoRefOff.status, 200, rGoRefOff.text);
    assert.equal(rGoRefOff.json.requiresReference, false);

    // Metode non-tunai berbasis BYO-keys (qris_dynamic tanpa credential_id) tidak bisa diaktifkan.
    const dynId = target.methods.qris_midtrans;
    const dynBefore = methodRow(dynId);
    assertApiError(
      await call('PATCH', METHOD_PATH(target.outletId, dynId), {
        auth: ownerA.auth,
        body: { isActive: true },
      }),
      404,
      'NOT_FOUND',
    );
    assert.deepEqual(methodRow(dynId), dynBefore);
    assert.equal(dynBefore[8], 'f', 'qris_dynamic tanpa kredensial tetap nonaktif');
  });

  test('[QA-POS006-01] Karakter kontrol (NUL 0x00, ESC/POS 0x1B/0x1D, C0/C1) & pemisah baris di label wajib ditolak 400', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-ctrl');
    const target = createTestOutletWithMethods(ID.tenantA);
    const edc = target.methods.edc;
    const before = methodRow(edc);
    const auditBefore = auditCountFor(edc);

    const NUL = String.fromCharCode(0x00);
    const BEL = String.fromCharCode(0x07);
    const BS = String.fromCharCode(0x08);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);

    const payloads = [
      ['NUL di label', `EDC${NUL}Nul`],
      ['NUL tunggal', NUL],
      ['ESC/POS buka laci (ESC p)', `EDC${ESC}p\x01\x19\xfa`],
      ['ESC/POS potong kertas (GS V)', `QR${GS}V\x01`],
      ['ESC/POS reset (ESC @)', `${ESC}@Tunai`],
      ['C0 kontrol BEL/BS/DEL', `A${BEL}${BS}${DEL}B`],
      ['C1 CSI (U+009B)', 'A\u009b31mB'],
      ['Newline LF satu baris', 'QRIS\nPalsu'],
      ['CR satu baris', 'EDC\rFake'],
      ['Unicode LS (U+2028)', 'QRIS\u2028X'],
      ['Unicode PS (U+2029)', 'QRIS\u2029X'],
      ['Unicode NEL (U+0085)', 'QRIS\u0085X'],
    ];

    const failures = [];
    for (const [desc, label] of payloads) {
      const r = await call('PATCH', METHOD_PATH(target.outletId, edc), {
        auth: ownerA.auth,
        body: { label },
      });
      if (r.status !== 400 || r.json?.code !== 'VALIDATION') {
        failures.push(`${desc}: HTTP ${String(r.status)} ${r.json?.code ?? 'OK'}`);
      }
    }
    assert.deepEqual(
      failures,
      [],
      `[QA-POS006-01] karakter kontrol/ESC-POS/baris baru di label tidak ditolak 400 VALIDATION:\n  - ${failures.join('\n  - ')}`,
    );
    assert.deepEqual(methodRow(edc), before);
    assert.equal(auditCountFor(edc), auditBefore);
  });

  test('Payload HTML/script di label: respons tetap JSON aman dengan header anti-sniff, CSP ketat, & no-store', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-html');
    const target = createTestOutletWithMethods(ID.tenantA);
    const xss = '<script>alert(1)</script>'; // 25 karakter (<= 30)

    const p = await call('PATCH', METHOD_PATH(target.outletId, target.methods.edc), {
      auth: ownerA.auth,
      body: { label: xss },
    });
    assert.equal(p.status, 200, p.text);
    const g = await call('GET', METHODS_PATH(target.outletId), { auth: ownerA.auth });
    assert.equal(g.status, 200, g.text);
    for (const res of [p, g]) {
      assert.match(res.headers.get('content-type') ?? '', /^application\/json\b/i);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.equal(
        res.headers.get('content-security-policy'),
        "default-src 'none'; frame-ancestors 'none'",
      );
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
    assert.equal(g.json.methods.find((m) => m.id === target.methods.edc)?.label, xss);
  });
});

describe('4. Kebocoran kredensial, audit trail, konkurensi PATCH paralel, & imutabilitas', () => {
  test('Tidak ada kebocoran credential_id, provider, atau token di respons API, audit_log, maupun log API', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-leak');
    const sentinelCredentialId = uuidv7();
    const target = createTestOutletWithMethods(ID.tenantA, {
      withQrisDynamic: true,
      credentialId: sentinelCredentialId,
    });
    // Pasang sentinel credential_id juga pada satu baris yang terlihat (edc) untuk memastikan tidak pernah diserialisasi.
    const visibleCredId = uuidv7();
    q(
      `update pos.outlet_payment_method
          set credential_id = ${lit(visibleCredId)}
        where id = ${lit(target.methods.edc)}`,
    );

    const g = await call('GET', METHODS_PATH(target.outletId), { auth: ownerA.auth });
    assert.equal(g.status, 200, g.text);
    for (const m of g.json.methods) {
      assert.deepEqual(
        Object.keys(m).sort(),
        EXPECTED_METHOD_KEYS,
        `field ekstra di GET: ${JSON.stringify(m)}`,
      );
    }

    const p = await call('PATCH', METHOD_PATH(target.outletId, target.methods.edc), {
      auth: ownerA.auth,
      body: { label: 'Kartu BCA' },
    });
    assert.equal(p.status, 200, p.text);
    assert.deepEqual(Object.keys(p.json).sort(), EXPECTED_METHOD_KEYS);

    const allRespText = `${g.text}\n${p.text}`;
    for (const secret of [
      sentinelCredentialId,
      visibleCredId,
      'credentialId',
      'credential_id',
      'midtrans',
      'qrisExpiryMinutes',
    ]) {
      assert.ok(
        !allRespText.includes(secret),
        `nilai sensitif/internal bocor di respons HTTP: ${secret}`,
      );
    }

    const auditDump = q1(
      `select coalesce(string_agg(coalesce(before::text, '') || ' ' || coalesce(after::text, ''), ' '), '')
         from platform.audit_log
        where outlet_id = ${lit(target.outletId)}`,
    );
    for (const secret of [sentinelCredentialId, visibleCredId, 'midtrans', ...issuedTokens]) {
      assert.ok(!auditDump.includes(secret), `nilai sensitif/token bocor ke audit_log`);
    }

    if (process.env.E2E_API_LOG) {
      const apiLog = readFileSync(process.env.E2E_API_LOG, 'utf8');
      for (const secret of [sentinelCredentialId, visibleCredId, ...issuedTokens]) {
        assert.ok(!apiLog.includes(secret), 'nilai sensitif/token bocor ke log API');
      }
    }
  });

  test('Audit trail (same tx, before/after, 0 outbox), no-op tanpa tulisan/audit, & konkurensi PATCH paralel FOR UPDATE', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-audit');
    const target = createTestOutletWithMethods(ID.tenantA);
    const edc = target.methods.edc;
    const outboxBefore = Number(q1('select count(*) from platform.outbox_event'));

    // 1. PATCH berubah (pakai methodId huruf besar) -> 1 audit akurat (entity_id dinormalisasi huruf kecil), 0 outbox baru.
    const u1 = await call('PATCH', METHOD_PATH(target.outletId, edc.toUpperCase()), {
      auth: ownerA.auth,
      body: { label: 'Kartu Debit', requiresReference: false },
    });
    assert.equal(u1.status, 200, u1.text);
    assert.equal(auditCountFor(edc), 1);
    assert.equal(Number(q1('select count(*) from platform.outbox_event')), outboxBefore);

    const a1 = latestAudit(edc);
    assert.equal(a1.tenantId, ID.tenantA);
    assert.equal(a1.outletId, target.outletId);
    assert.equal(a1.actorUserId, ID.rina);
    assert.equal(a1.entityType, 'pos.outlet_payment_method');
    assert.equal(a1.entityId, edc);
    assert.equal(a1.result, 'ok');
    assert.equal(a1.sameTx, true);
    assert.deepEqual(a1.before, {
      code: 'edc',
      isActive: true,
      requiresReference: true,
      label: 'EDC',
    });
    assert.deepEqual(a1.after, {
      code: 'edc',
      isActive: true,
      requiresReference: false,
      label: 'Kartu Debit',
    });

    // 2. PATCH isi sama (termasuk spasi yang di-trim jadi identik) -> 200 tanpa audit & tanpa ubah updated_at.
    const rowBeforeNoop = methodRow(edc);
    const uSame = await call('PATCH', METHOD_PATH(target.outletId, edc), {
      auth: ownerA.auth,
      body: { label: '  Kartu Debit ', requiresReference: false },
    });
    assert.equal(uSame.status, 200, uSame.text);
    assert.equal(auditCountFor(edc), 1);
    assert.deepEqual(methodRow(edc), rowBeforeNoop, 'no-op menyentuh updated_at');

    // 3. Balapan 2 PATCH paralel pada field sama (label) -> keduanya 200, rantai audit 1->2->3 utuh.
    const lock1 = await holdLock(
      `select id from pos.outlet_payment_method where id = ${lit(edc)} for update`,
    );
    let rA;
    let rB;
    try {
      const pA = call('PATCH', METHOD_PATH(target.outletId, edc), {
        auth: ownerA.auth,
        body: { label: 'EDC Alpha' },
      });
      const pB = call('PATCH', METHOD_PATH(target.outletId, edc), {
        auth: ownerA.auth,
        body: { label: 'EDC Beta' },
      });
      await waitAppBlocked(2);
      await lock1.release();
      [rA, rB] = await Promise.all([pA, pB]);
    } catch (e) {
      await lock1.release();
      throw e;
    }
    assert.equal(rA.status, 200, rA.text);
    assert.equal(rB.status, 200, rB.text);
    assert.equal(auditCountFor(edc), 3);

    const chain = q(
      `select before->>'label', after->>'label'
         from platform.audit_log
        where action = 'pos.payment_method.update' and entity_id = ${lit(edc)}
        order by id asc`,
    );
    assert.equal(chain.length, 3);
    assert.equal(chain[0][1], chain[1][0], 'rantai audit 1->2 terputus');
    assert.equal(chain[1][1], chain[2][0], 'rantai audit 2->3 terputus');
    assert.equal(
      methodRow(edc)[5],
      chain[2][1],
      'nilai DB akhir tidak cocok dengan audit terakhir',
    );

    // 4. Balapan 2 PATCH paralel pada field BERBEDA (label vs requiresReference) -> tak ada lost update.
    const qris = target.methods.qris_static;
    const lock2 = await holdLock(
      `select id from pos.outlet_payment_method where id = ${lit(qris)} for update`,
    );
    let rLabel;
    let rRef;
    try {
      const pLabel = call('PATCH', METHOD_PATH(target.outletId, qris), {
        auth: ownerA.auth,
        body: { label: 'QRIS Toko' },
      });
      const pRef = call('PATCH', METHOD_PATH(target.outletId, qris), {
        auth: ownerA.auth,
        body: { requiresReference: false },
      });
      await waitAppBlocked(2);
      await lock2.release();
      [rLabel, rRef] = await Promise.all([pLabel, pRef]);
    } catch (e) {
      await lock2.release();
      throw e;
    }
    assert.equal(rLabel.status, 200, rLabel.text);
    assert.equal(rRef.status, 200, rRef.text);
    const finalQris = methodRow(qris);
    assert.equal(finalQris[5], 'QRIS Toko', 'lost update pada label');
    assert.equal(finalQris[9], 'f', 'lost update pada requires_reference');
    assert.equal(auditCountFor(qris), 2);
  });

  test('Imutabilitas & CHECK DB: role app ditolak UPDATE/DELETE audit_log, DELETE metode, & CHECK code/qris', async (t) => {
    if (appDbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-immut');
    const target = createTestOutletWithMethods(ID.tenantA);
    const edc = target.methods.edc;

    const u = await call('PATCH', METHOD_PATH(target.outletId, edc), {
      auth: ownerA.auth,
      body: { label: 'EDC Imut' },
    });
    assert.equal(u.status, 200, u.text);
    const auditRow = latestAudit(edc);
    assert.ok(auditRow?.id);

    // Role app tidak boleh UPDATE/DELETE audit_log.
    assert.match(
      qAppErr(
        `update platform.audit_log set after = '{"tampered":true}'::jsonb where id = ${lit(auditRow.id)}`,
        ID.tenantA,
      ) ?? '',
      /permission denied/i,
    );
    assert.match(
      qAppErr(`delete from platform.audit_log where id = ${lit(auditRow.id)}`, ID.tenantA) ?? '',
      /permission denied/i,
    );

    // Role app tidak boleh DELETE baris pos.outlet_payment_method.
    assert.match(
      qAppErr(`delete from pos.outlet_payment_method where id = ${lit(edc)}`, ID.tenantA) ?? '',
      /permission denied/i,
    );

    // CHECK DB menolak code tidak valid dan qris_expiry_minutes di luar 15..60 meski langsung sebagai app.
    assert.match(
      qAppErr(
        `update pos.outlet_payment_method set code = 'BAD-CODE!' where id = ${lit(edc)}`,
        ID.tenantA,
      ) ?? '',
      /outlet_payment_method_code_ck|check constraint/i,
    );
    assert.match(
      qAppErr(
        `update pos.outlet_payment_method set qris_expiry_minutes = 10 where id = ${lit(edc)}`,
        ID.tenantA,
      ) ?? '',
      /outlet_payment_method_qris_ck|check constraint/i,
    );
    assert.match(
      qAppErr(
        `update pos.outlet_payment_method set qris_expiry_minutes = 61 where id = ${lit(edc)}`,
        ID.tenantA,
      ) ?? '',
      /outlet_payment_method_qris_ck|check constraint/i,
    );

    assert.deepEqual(latestAudit(edc), auditRow);
  });
});

describe('5. RLS langsung sebagai role app (NOBYPASSRLS)', () => {
  test('Query langsung role app pada pos.outlet_payment_method & platform.audit_log: isolasi baca & tulis silang', async (t) => {
    if (appDbGuard(t)) return;

    const [rolSuper, rolBypass] = q(
      "select rolsuper, rolbypassrls from pg_roles where rolname = 'app'",
    )[0];
    assert.equal(rolSuper, 'f', 'role app tidak boleh superuser');
    assert.equal(rolBypass, 'f', 'role app tidak boleh BYPASSRLS');

    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'pm-rls-a');
    const ownerB = await loginBackoffice(ID.tenantB, ID.andi, 'pm-rls-b');
    const outA = createTestOutletWithMethods(ID.tenantA);
    const outB = createTestOutletWithMethods(ID.tenantB);

    assert.equal(
      (
        await call('PATCH', METHOD_PATH(outA.outletId, outA.methods.edc), {
          auth: ownerA.auth,
          body: { label: 'RLS A' },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call('PATCH', METHOD_PATH(outB.outletId, outB.methods.edc), {
          auth: ownerB.auth,
          body: { label: 'RLS B' },
        })
      ).status,
      200,
    );

    for (const tbl of ['pos.outlet_payment_method', 'platform.audit_log']) {
      assert.equal(qApp(`select count(*) from ${tbl}`)[0]?.[0], '0', `${tbl} bocor tanpa tenant`);
      assert.equal(
        qApp(`select count(*) from ${tbl}`, ZERO_UUID)[0]?.[0],
        '0',
        `${tbl} bocor di UUID nol`,
      );
      assert.ok(
        Number(
          qApp(
            `select count(*) from ${tbl} where tenant_id = ${lit(ID.tenantA)}`,
            ID.tenantA,
          )[0]?.[0],
        ) > 0,
        `${tbl} kosong di konteks A`,
      );
      assert.equal(
        qApp(
          `select count(*) from ${tbl} where tenant_id = ${lit(ID.tenantB)}`,
          ID.tenantA,
        )[0]?.[0],
        '0',
        `${tbl} bocor baris B di konteks A`,
      );
      assert.equal(
        qApp(
          `select count(*) from ${tbl} where tenant_id = ${lit(ID.tenantA)}`,
          ID.tenantB,
        )[0]?.[0],
        '0',
        `${tbl} bocor baris A di konteks B`,
      );
    }

    // Cross-tenant UPDATE oleh app (konteks A menarget baris outlet B) -> 0 baris berubah.
    const beforeEdcB = methodRow(outB.methods.edc);
    qApp(
      `update pos.outlet_payment_method set label = 'RLS Bypass', is_active = false where id = ${lit(outB.methods.edc)}`,
      ID.tenantA,
    );
    assert.deepEqual(
      methodRow(outB.methods.edc),
      beforeEdcB,
      'RLS gagal mencegah UPDATE lintas tenant',
    );

    // Cross-tenant INSERT oleh app (konteks A menyisipkan tenant_id = B) -> ditolak WITH CHECK.
    const insMethodErr = qAppErr(
      `insert into pos.outlet_payment_method (id, tenant_id, outlet_id, code, kind, label)
       values (${lit(uuidv7())}, ${lit(ID.tenantB)}, ${lit(outB.outletId)}, 'qa_cross', 'edc', 'Cross')`,
      ID.tenantA,
    );
    assert.match(insMethodErr ?? '', /row-level security policy/i);

    const insAuditErr = qAppErr(
      `insert into platform.audit_log (id, tenant_id, action, result, entity_type, entity_id)
       values (${lit(uuidv7())}, ${lit(ID.tenantB)}, 'pos.payment_method.update', 'ok', 'pos.outlet_payment_method', ${lit(uuidv7())})`,
      ID.tenantA,
    );
    assert.match(insAuditErr ?? '', /row-level security policy/i);
  });
});
