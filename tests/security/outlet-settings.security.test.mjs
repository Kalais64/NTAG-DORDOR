// CORE_SHIFT-002 (setelan shift & kas, PR #72) & CORE_IAM-009 (profil outlet & teks struk, PR #74) ·
// Uji keamanan terhadap API BERJALAN (black-box) + bukti DB role `app` (NOBYPASSRLS).
// Celah cakupan: CORE_POS-005 (setelan pajak & riwayat versi, PR #71 merge 93169ab) belum diuji lewat HTTP di sini
// (hanya RLS dasar `pos.outlet_tax_settings`); tindak lanjut `version` 409/balapan/riwayat: docs/qa/SEC-OUTLET-SETTINGS.md.
//
// Cakupan:
//   1. IDOR & otorisasi: outletId tenant lain -> 404 byte-identik; outlet sendiri tanpa izin -> 403;
//      izin baca `iam.outlet.settings.view` tidak bisa menulis; lintas izin; cabut izin instan; lintas skema token.
//   2. Validasi input CORE_SHIFT-002: bigint Rupiah utuh (tolak pecahan/negatif/overflow/string aneh/strict),
//      `blindClose`, `dayAutoCloseDelayMinutes` 0..360, serta CHECK DB `outlet_shift_settings_ck`.
//   3. Validasi input CORE_IAM-009: panjang/baris teks struk, karakter kontrol & injeksi ESC/POS (`[QA-SET-01]`),
//      pemisah baris Unicode (`[QA-SET-02]`), HTML/script + header keamanan JSON, zona waktu (`setup` saja), jam tutup hari.
//   4. Audit trail & imutabilitas: siapa/tenant/outlet/before/after, no-op tanpa audit, balapan paralel `FOR UPDATE`,
//      role `app` dilarang UPDATE/DELETE `platform.audit_log` dan DELETE tabel setelan.
//   5. RLS langsung role `app` (NOBYPASSRLS) pada `shift.outlet_shift_settings`, `iam.outlet`, `platform.audit_log`,
//      dan `pos.outlet_tax_settings`.
//
// Env: `./lib/e1-client.mjs` + `./lib/pg-admin.mjs` (`E2E_DB_URL`, `E2E_APP_DB_URL`, `E2E_PSQL`).
// Tanpa literal rahasia/JWT di repo — seluruh akun, sandi, dan token uji dibangkitkan saat runtime.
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

const SHIFT_PATH = (outletId) => `/outlets/${outletId}/shift-settings`;
const PROFILE_PATH = (outletId) => `/outlets/${outletId}/profile`;

const BASE_SHIFT = Object.freeze({
  defaultOpeningFloat: 200_000,
  cashVarianceTolerance: 5_000,
  cashOutApprovalLimit: 50_000,
  blindClose: false,
  dayAutoCloseDelayMinutes: 30,
});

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
  let out = 'Q';
  for (const b of buf) out += letters[b % letters.length];
  return out;
};

/** Buat outlet uji terisolasi + baris `shift.outlet_shift_settings` di tenant tertentu. */
function createTestOutlet(
  tenantId,
  { status = 'active', timezone = 'Asia/Jakarta', dayCutoff = '05:00' } = {},
) {
  const outletId = uuidv7();
  const shiftSettingsId = uuidv7();
  const code = randCode();
  q(
    `insert into iam.outlet (id, tenant_id, code, name, timezone, day_cutoff, status)
     values (${lit(outletId)}, ${lit(tenantId)}, ${lit(code)}, ${lit(`QA Outlet ${code}`)}, ${lit(timezone)}, ${lit(dayCutoff)}, ${lit(status)})`,
  );
  q(
    `insert into shift.outlet_shift_settings
       (id, tenant_id, outlet_id, default_opening_float, cash_variance_tolerance, cash_out_approval_limit, blind_close, day_auto_close_delay_minutes)
     values (${lit(shiftSettingsId)}, ${lit(tenantId)}, ${lit(outletId)}, 0, 10000, 100000, true, 60)`,
  );
  createdOutlets.push(outletId);
  return { outletId, shiftSettingsId, code };
}

/** Buat user baru di tenant + tautkan ke peran sistem di outlet tertentu (`null` = semua outlet). */
function createStaffWithSystemRole(tenantId, roleCode, outletId, name) {
  const userId = createUser(tenantId, name);
  createdUsers.push(userId);
  const uorId = uuidv7();
  q(
    `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
     select ${lit(uorId)}, tenant_id, ${lit(userId)}, id, ${outletId ? lit(outletId) : 'null'}
       from iam.role where tenant_id = ${lit(tenantId)} and code = ${lit(roleCode)}`,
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

const shiftRow = (outletId) =>
  q(
    `select id, tenant_id, default_opening_float, cash_variance_tolerance, cash_out_approval_limit,
            blind_close, day_auto_close_delay_minutes
       from shift.outlet_shift_settings where outlet_id = ${lit(outletId)}`,
  )[0];

const outletRow = (outletId) =>
  q(
    `select id, tenant_id, name, coalesce(npwpd, '<NULL>'), receipt_header, receipt_footer,
            timezone::text, status::text, day_cutoff::text,
            coalesce(day_cutoff_next::text, ''), coalesce(day_cutoff_next_from::text, '')
       from iam.outlet where id = ${lit(outletId)}`,
  )[0];

const auditCount = (action, entityId) =>
  Number(
    q1(
      `select count(*) from platform.audit_log where action = ${lit(action)} and entity_id = ${lit(entityId)}`,
    ),
  );

const latestAudit = (action, entityId) => {
  const raw = q1(
    `select json_build_object(
       'id', id,
       'tenantId', tenant_id,
       'outletId', outlet_id,
       'actorUserId', actor_user_id,
       'entityType', entity_type,
       'entityId', entity_id,
       'result', result,
       'before', before,
       'after', after
     )::text
       from platform.audit_log
      where action = ${lit(action)} and entity_id = ${lit(entityId)}
      order by id desc limit 1`,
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
    q(`delete from shift.outlet_shift_settings where outlet_id = ${lit(oid)}`);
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

describe('1. IDOR, izin baca vs tulis, & lintas skema token (CORE_SHIFT-002 & CORE_IAM-009)', () => {
  test('IDOR lintas tenant & manipulasi outletId di path -> 404 byte-identik tanpa bocor atau audit', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'idor-a');
    const ownerB = await loginBackoffice(ID.tenantB, ID.andi, 'idor-b');

    const beforeShiftB = shiftRow(ID.outletB);
    const beforeProfileB = outletRow(ID.outletB);
    const beforeShiftA = shiftRow(ID.outletA);
    const beforeProfileA = outletRow(ID.outletA);
    const shiftAuditBefore = Number(
      q1("select count(*) from platform.audit_log where action = 'shift.settings.update'"),
    );
    const profileAuditBefore = Number(
      q1("select count(*) from platform.audit_log where action = 'iam.outlet.update'"),
    );

    // Baseline 404 untuk UUID acak sebagai acuan byte-identik.
    const baselineShiftGet = await call('GET', SHIFT_PATH(uuidv7()), { auth: ownerA.auth });
    const baselineProfileGet = await call('GET', PROFILE_PATH(uuidv7()), { auth: ownerA.auth });
    assertApiError(baselineShiftGet, 404, 'NOT_FOUND');
    assertApiError(baselineProfileGet, 404, 'NOT_FOUND');

    const badIds = [
      ID.outletB,
      ID.outletB.toUpperCase(),
      ZERO_UUID,
      uuidv7(),
      'bukan-uuid',
      encodeURIComponent("' OR 1=1--"),
      encodeURIComponent(`{${ID.outletB}}`),
      encodeURIComponent(`${ID.outletB} `),
    ];

    for (const oid of badIds) {
      const gShift = await call('GET', SHIFT_PATH(oid), { auth: ownerA.auth });
      assertApiError(gShift, 404, 'NOT_FOUND');
      assert.equal(gShift.text, baselineShiftGet.text, `bocor respons GET shift ${oid}`);

      const pShift = await call('PUT', SHIFT_PATH(oid), { auth: ownerA.auth, body: BASE_SHIFT });
      assertApiError(pShift, 404, 'NOT_FOUND');
      assert.equal(pShift.text, baselineShiftGet.text, `bocor respons PUT shift ${oid}`);

      const gProf = await call('GET', PROFILE_PATH(oid), { auth: ownerA.auth });
      assertApiError(gProf, 404, 'NOT_FOUND');
      assert.equal(gProf.text, baselineProfileGet.text, `bocor respons GET profile ${oid}`);

      const pProf = await call('PATCH', PROFILE_PATH(oid), {
        auth: ownerA.auth,
        body: { name: 'Dibajak' },
      });
      assertApiError(pProf, 404, 'NOT_FOUND');
      assert.equal(pProf.text, baselineProfileGet.text, `bocor respons PATCH profile ${oid}`);
    }

    // Arah sebaliknya: Owner B mencoba mengakses outlet A.
    for (const [m, p, b] of [
      ['GET', SHIFT_PATH(ID.outletA)],
      ['PUT', SHIFT_PATH(ID.outletA), BASE_SHIFT],
      ['GET', PROFILE_PATH(ID.outletA)],
      ['PATCH', PROFILE_PATH(ID.outletA), { name: 'Dibajak B' }],
    ]) {
      const r = await call(m, p, { auth: ownerB.auth, body: b });
      assertApiError(r, 404, 'NOT_FOUND');
      assert.equal(r.text, baselineShiftGet.text);
    }

    assert.deepEqual(shiftRow(ID.outletB), beforeShiftB, 'setelan shift B berubah');
    assert.deepEqual(outletRow(ID.outletB), beforeProfileB, 'profil outlet B berubah');
    assert.deepEqual(shiftRow(ID.outletA), beforeShiftA, 'setelan shift A berubah');
    assert.deepEqual(outletRow(ID.outletA), beforeProfileA, 'profil outlet A berubah');
    assert.equal(
      Number(q1("select count(*) from platform.audit_log where action = 'shift.settings.update'")),
      shiftAuditBefore,
    );
    assert.equal(
      Number(q1("select count(*) from platform.audit_log where action = 'iam.outlet.update'")),
      profileAuditBefore,
    );
  });

  test('Outlet sendiri tanpa izin -> 403; izin baca iam.outlet.settings.view tak bisa menulis; lintas izin & cabut instan', async (t) => {
    if (dbGuard(t)) return;
    // Manager hanya di A·SNP (memegang iam.outlet.settings.view, tanpa shift.settings.manage & iam.outlet.manage).
    const managerId = createStaffWithSystemRole(ID.tenantA, 'manager', ID.outletA, 'QA Mgr SNP');
    const cashierId = createStaffWithSystemRole(ID.tenantA, 'cashier', ID.outletA, 'QA Kasir SNP');
    const noRoleId = createUser(ID.tenantA, 'QA Tanpa Peran');
    createdUsers.push(noRoleId);

    const mgr = await loginBackoffice(ID.tenantA, managerId, 'mgr-snp');
    const kasir = await loginBackoffice(ID.tenantA, cashierId, 'kasir-snp');
    const noRole = await loginBackoffice(ID.tenantA, noRoleId, 'norole');

    // Manager SNP: GET 200 dengan canEdit=false, tetapi PUT/PATCH -> 403.
    const gShiftSnp = await call('GET', SHIFT_PATH(ID.outletA), { auth: mgr.auth });
    assert.equal(gShiftSnp.status, 200, gShiftSnp.text);
    assert.equal(gShiftSnp.json.canEdit, false);

    const gProfSnp = await call('GET', PROFILE_PATH(ID.outletA), { auth: mgr.auth });
    assert.equal(gProfSnp.status, 200, gProfSnp.text);
    assert.equal(gProfSnp.json.canEdit, false);

    const beforeShiftA = shiftRow(ID.outletA);
    const beforeProfA = outletRow(ID.outletA);
    assertApiError(
      await call('PUT', SHIFT_PATH(ID.outletA), { auth: mgr.auth, body: BASE_SHIFT }),
      403,
      'FORBIDDEN',
    );
    assertApiError(
      await call('PATCH', PROFILE_PATH(ID.outletA), { auth: mgr.auth, body: { name: 'Mgr Edit' } }),
      403,
      'FORBIDDEN',
    );
    assert.deepEqual(shiftRow(ID.outletA), beforeShiftA);
    assert.deepEqual(outletRow(ID.outletA), beforeProfA);

    // Manager SNP ke outlet lain tenant sendiri (A·KMG, huruf kecil & kapital) -> 403.
    for (const kmg of [ID.outletAKmg, ID.outletAKmg.toUpperCase()]) {
      assertApiError(await call('GET', SHIFT_PATH(kmg), { auth: mgr.auth }), 403, 'FORBIDDEN');
      assertApiError(
        await call('PUT', SHIFT_PATH(kmg), { auth: mgr.auth, body: BASE_SHIFT }),
        403,
        'FORBIDDEN',
      );
      assertApiError(await call('GET', PROFILE_PATH(kmg), { auth: mgr.auth }), 403, 'FORBIDDEN');
      assertApiError(
        await call('PATCH', PROFILE_PATH(kmg), { auth: mgr.auth, body: { name: 'Mgr KMG' } }),
        403,
        'FORBIDDEN',
      );
    }

    // Kasir & user tanpa peran di outlet sendiri -> 403 di GET maupun tulis.
    for (const actor of [kasir, noRole]) {
      assertApiError(
        await call('GET', SHIFT_PATH(ID.outletA), { auth: actor.auth }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('PUT', SHIFT_PATH(ID.outletA), { auth: actor.auth, body: BASE_SHIFT }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('GET', PROFILE_PATH(ID.outletA), { auth: actor.auth }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('PATCH', PROFILE_PATH(ID.outletA), { auth: actor.auth, body: { name: 'No' } }),
        403,
        'FORBIDDEN',
      );
    }

    // Isolasi lintas izin & pencabutan izin baca instan (tanpa login ulang).
    const testOutlet = createTestOutlet(ID.tenantA);
    const shiftOnly = createCustomRoleStaff(
      ID.tenantA,
      testOutlet.outletId,
      ['iam.outlet.settings.view', 'shift.settings.manage'],
      'shift-only',
    );
    const profOnly = createCustomRoleStaff(
      ID.tenantA,
      testOutlet.outletId,
      ['iam.outlet.settings.view', 'iam.outlet.manage'],
      'prof-only',
    );
    const sActor = await loginBackoffice(ID.tenantA, shiftOnly.userId, 'shift-only');
    const pActor = await loginBackoffice(ID.tenantA, profOnly.userId, 'prof-only');

    // Pemegang shift.settings.manage tidak bisa PATCH profil; pemegang iam.outlet.manage tidak bisa PUT shift.
    const sGetProf = await call('GET', PROFILE_PATH(testOutlet.outletId), { auth: sActor.auth });
    assert.equal(sGetProf.status, 200);
    assert.equal(sGetProf.json.canEdit, false);
    assertApiError(
      await call('PATCH', PROFILE_PATH(testOutlet.outletId), {
        auth: sActor.auth,
        body: { name: 'Escalate' },
      }),
      403,
      'FORBIDDEN',
    );

    const pGetShift = await call('GET', SHIFT_PATH(testOutlet.outletId), { auth: pActor.auth });
    assert.equal(pGetShift.status, 200);
    assert.equal(pGetShift.json.canEdit, false);
    assertApiError(
      await call('PUT', SHIFT_PATH(testOutlet.outletId), { auth: pActor.auth, body: BASE_SHIFT }),
      403,
      'FORBIDDEN',
    );

    // Cabut iam.outlet.settings.view dari peran khusus -> request berikutnya (token sama) langsung 403.
    q(
      `delete from iam.role_permission
        where role_id = ${lit(shiftOnly.roleId)} and permission = 'iam.outlet.settings.view'`,
    );
    assertApiError(
      await call('GET', SHIFT_PATH(testOutlet.outletId), { auth: sActor.auth }),
      403,
      'FORBIDDEN',
    );
    assertApiError(
      await call('GET', PROFILE_PATH(testOutlet.outletId), { auth: sActor.auth }),
      403,
      'FORBIDDEN',
    );
  });

  test('Decoy header/query/body diabaikan; lintas skema token & user disabled -> 401 sebelum resolveOutlet', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'decoy-a');
    const posRina = await bearer(T.kota, ID.rina, PIN.rina);

    // Header/query palsu diarahkan ke outlet B / KMG tetap diabaikan (otorisasi dari path + JWT tid).
    const decoyHeaders = {
      'x-tenant-id': ID.tenantB,
      'x-outlet-id': ID.outletB,
      'outlet-id': ID.outletAKmg,
    };
    const rGet = await call(
      'GET',
      `${SHIFT_PATH(ID.outletA)}?outletId=${ID.outletB}&tenantId=${ID.tenantB}`,
      { auth: ownerA.auth, headers: decoyHeaders },
    );
    assert.equal(rGet.status, 200, rGet.text);
    assert.equal(rGet.json.canEdit, true);

    // Field asing di body (tenantId/outletId/status/dayCutoffNext) -> 400 VALIDATION (strictObject).
    assertApiError(
      await call('PUT', SHIFT_PATH(ID.outletA), {
        auth: ownerA.auth,
        body: { ...BASE_SHIFT, tenantId: ID.tenantB },
      }),
      400,
      'VALIDATION',
    );
    assertApiError(
      await call('PUT', SHIFT_PATH(ID.outletA), {
        auth: ownerA.auth,
        body: { ...BASE_SHIFT, outletId: ID.outletB },
      }),
      400,
      'VALIDATION',
    );
    for (const extra of [
      { name: 'X', tenantId: ID.tenantB },
      { name: 'X', outletId: ID.outletB },
      { name: 'X', status: 'setup' },
      { name: 'X', dayCutoffNext: '02:00' },
      { name: 'X', dayCutoffNextFrom: '2026-01-01' },
      { name: 'X', code: 'HACK' },
    ]) {
      assertApiError(
        await call('PATCH', PROFILE_PATH(ID.outletA), { auth: ownerA.auth, body: extra }),
        400,
        'VALIDATION',
      );
    }

    // Token salah skema / palsu / tanpa auth -> 401.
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
      assertApiError(await call('GET', SHIFT_PATH(ID.outletA), { auth }), 401, 'UNAUTHENTICATED');
      assertApiError(
        await call('PUT', SHIFT_PATH(ID.outletA), { auth, body: BASE_SHIFT }),
        401,
        'UNAUTHENTICATED',
      );
      assertApiError(await call('GET', PROFILE_PATH(ID.outletA), { auth }), 401, 'UNAUTHENTICATED');
      assertApiError(
        await call('PATCH', PROFILE_PATH(ID.outletA), { auth, body: { name: 'Bad' } }),
        401,
        'UNAUTHENTICATED',
      );
    }

    // User dinonaktifkan di tengah sesi -> 401 walau target outlet B (tidak bisa memindai 404).
    const tempOwnerId = createStaffWithSystemRole(ID.tenantA, 'owner', null, 'QA Disabled');
    const tempOwner = await loginBackoffice(ID.tenantA, tempOwnerId, 'disabled-mid');
    q(`update iam."user" set status = 'disabled' where id = ${lit(tempOwnerId)}`);
    assertApiError(
      await call('GET', SHIFT_PATH(ID.outletB), { auth: tempOwner.auth }),
      401,
      'UNAUTHENTICATED',
    );
    assertApiError(
      await call('GET', PROFILE_PATH(ID.outletB), { auth: tempOwner.auth }),
      401,
      'UNAUTHENTICATED',
    );
  });
});

describe('2. Validasi input CORE_SHIFT-002 (bigint Rupiah utuh & jeda tutup hari)', () => {
  test('Batas sah (0 & Rp100.000.000, jeda 0 & 360) + refleksi ke GET /shifts/current; tolak pecahan/negatif/overflow/string aneh', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'shift-val');
    const target = createTestOutlet(ID.tenantA);

    // Batas minimum (semua 0) & maksimum (Rp100.000.000, jeda 360).
    const minBody = {
      defaultOpeningFloat: 0,
      cashVarianceTolerance: 0,
      cashOutApprovalLimit: 0,
      blindClose: false,
      dayAutoCloseDelayMinutes: 0,
    };
    const rMin = await call('PUT', SHIFT_PATH(target.outletId), {
      auth: ownerA.auth,
      body: minBody,
    });
    assert.equal(rMin.status, 200, rMin.text);
    assert.deepEqual(rMin.json.settings, minBody);

    const maxBody = {
      defaultOpeningFloat: 100_000_000,
      cashVarianceTolerance: 100_000_000,
      cashOutApprovalLimit: 100_000_000,
      blindClose: true,
      dayAutoCloseDelayMinutes: 360,
    };
    const rMax = await call('PUT', SHIFT_PATH(target.outletId), {
      auth: ownerA.auth,
      body: maxBody,
    });
    assert.equal(rMax.status, 200, rMax.text);
    assert.deepEqual(rMax.json.settings, maxBody);

    const snapshotBeforeBad = shiftRow(target.outletId);
    const auditBeforeBad = auditCount('shift.settings.update', target.shiftSettingsId);

    // Nilai buruk untuk setiap kolom uang (negatif, pecahan, overflow, string/tipe aneh).
    const badAmounts = [
      -1,
      -100_000,
      -0.01,
      0.5,
      100.01,
      199_999.99,
      1e-5,
      100_000_001,
      999_999_999_999,
      Number.MAX_SAFE_INTEGER,
      '200000',
      '200000n',
      'NaN',
      'Infinity',
      '',
      null,
      true,
      [],
      {},
    ];
    for (const field of ['defaultOpeningFloat', 'cashVarianceTolerance', 'cashOutApprovalLimit']) {
      for (const bad of badAmounts) {
        const r = await call('PUT', SHIFT_PATH(target.outletId), {
          auth: ownerA.auth,
          body: { ...BASE_SHIFT, [field]: bad },
        });
        assertApiError(r, 400, 'VALIDATION');
      }
    }

    // Raw JSON: angka > MAX_SAFE_INTEGER, > int64 max, notasi ilmiah overflow, JSON rusak, array.
    const rawBadPayloads = [
      '{"defaultOpeningFloat":9007199254740992,"cashVarianceTolerance":0,"cashOutApprovalLimit":0,"blindClose":true,"dayAutoCloseDelayMinutes":0}',
      '{"defaultOpeningFloat":99999999999999999999,"cashVarianceTolerance":0,"cashOutApprovalLimit":0,"blindClose":true,"dayAutoCloseDelayMinutes":0}',
      '{"defaultOpeningFloat":1e20,"cashVarianceTolerance":0,"cashOutApprovalLimit":0,"blindClose":true,"dayAutoCloseDelayMinutes":0}',
      '{"defaultOpeningFloat":NaN,"cashVarianceTolerance":0,"cashOutApprovalLimit":0,"blindClose":true,"dayAutoCloseDelayMinutes":0}',
      '{"defaultOpeningFloat":Infinity,"cashVarianceTolerance":0,"cashOutApprovalLimit":0,"blindClose":true,"dayAutoCloseDelayMinutes":0}',
      '{broken-json',
      '[]',
    ];
    for (const raw of rawBadPayloads) {
      const r = await call('PUT', SHIFT_PATH(target.outletId), { auth: ownerA.auth, body: raw });
      assertApiError(r, 400, 'VALIDATION');
    }

    // blindClose, dayAutoCloseDelayMinutes, dan field kurang.
    for (const badBody of [
      { ...BASE_SHIFT, blindClose: 'true' },
      { ...BASE_SHIFT, blindClose: 1 },
      { ...BASE_SHIFT, blindClose: null },
      { ...BASE_SHIFT, dayAutoCloseDelayMinutes: -1 },
      { ...BASE_SHIFT, dayAutoCloseDelayMinutes: 361 },
      { ...BASE_SHIFT, dayAutoCloseDelayMinutes: 30.5 },
      { ...BASE_SHIFT, dayAutoCloseDelayMinutes: '30' },
      { ...BASE_SHIFT, dayAutoCloseDelayMinutes: null },
      {},
      { defaultOpeningFloat: 0 },
    ]) {
      assertApiError(
        await call('PUT', SHIFT_PATH(target.outletId), { auth: ownerA.auth, body: badBody }),
        400,
        'VALIDATION',
      );
    }

    assert.deepEqual(shiftRow(target.outletId), snapshotBeforeBad, 'input invalid mengubah DB');
    assert.equal(auditCount('shift.settings.update', target.shiftSettingsId), auditBeforeBad);

    // Pastikan setelan baru pada A·SNP tercermin di GET /shifts/current (lalu kembalikan ke nilai awal).
    const prevSnp = await call('GET', SHIFT_PATH(ID.outletA), { auth: ownerA.auth });
    assert.equal(prevSnp.status, 200);
    const origSettings = prevSnp.json.settings;
    const nextFloat = origSettings.defaultOpeningFloat === 250_000 ? 350_000 : 250_000;
    try {
      const u = await call('PUT', SHIFT_PATH(ID.outletA), {
        auth: ownerA.auth,
        body: { ...origSettings, defaultOpeningFloat: nextFloat },
      });
      assert.equal(u.status, 200, u.text);
      const posAuth = await bearer(T.kota, ID.sari, PIN.sari);
      const cur = await call('GET', '/shifts/current', { auth: posAuth });
      assert.equal(cur.status, 200, cur.text);
      assert.equal(cur.json.defaultOpeningFloat, nextFloat);
    } finally {
      await call('PUT', SHIFT_PATH(ID.outletA), { auth: ownerA.auth, body: origSettings });
    }
  });

  test('CHECK DB outlet_shift_settings_ck menolak nilai negatif dan jeda > 360 meski ditulis langsung sebagai app', async (t) => {
    if (appDbGuard(t)) return;
    const target = createTestOutlet(ID.tenantA);
    const negErr = qAppErr(
      `update shift.outlet_shift_settings set default_opening_float = -1 where outlet_id = ${lit(target.outletId)}`,
      ID.tenantA,
    );
    assert.match(negErr ?? '', /outlet_shift_settings_ck|check constraint/i);

    const delayErr = qAppErr(
      `update shift.outlet_shift_settings set day_auto_close_delay_minutes = 361 where outlet_id = ${lit(target.outletId)}`,
      ID.tenantA,
    );
    assert.match(delayErr ?? '', /outlet_shift_settings_ck|check constraint/i);
  });
});

describe('3. Validasi input CORE_IAM-009 (teks struk, kontrol/ESC-POS, HTML, zona waktu, jam tutup)', () => {
  test('Batas panjang & baris teks struk, nama, NPWPD, dan payload kosong', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'prof-val');
    const target = createTestOutlet(ID.tenantA);

    // Batas sah: 300 karakter tepat, 6 baris, nama 80 karakter, NPWPD 30 karakter & null.
    const sixLines = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'].join('\n');
    const rOk = await call('PATCH', PROFILE_PATH(target.outletId), {
      auth: ownerA.auth,
      body: {
        name: 'A'.repeat(80),
        npwpd: '1'.repeat(30),
        receiptHeader: 'H'.repeat(300),
        receiptFooter: sixLines,
      },
    });
    assert.equal(rOk.status, 200, rOk.text);
    assert.equal(rOk.json.profile.receiptHeader.length, 300);

    const rNull = await call('PATCH', PROFILE_PATH(target.outletId), {
      auth: ownerA.auth,
      body: { npwpd: null },
    });
    assert.equal(rNull.status, 200, rNull.text);
    assert.equal(rNull.json.profile.npwpd, null);

    const beforeBad = outletRow(target.outletId);
    const auditBeforeBad = auditCount('iam.outlet.update', target.outletId);

    const badBodies = [
      {},
      { name: '' },
      { name: '   ' },
      { name: 'A'.repeat(81) },
      { name: null },
      { npwpd: '' },
      { npwpd: '   ' },
      { npwpd: '9'.repeat(31) },
      { receiptHeader: 'H'.repeat(301) },
      { receiptFooter: 'F'.repeat(301) },
      { receiptHeader: ['1', '2', '3', '4', '5', '6', '7'].join('\n') },
      { receiptFooter: ['1', '2', '3', '4', '5', '6', '7'].join('\r\n') },
      { receiptFooter: ['1', '2', '3', '4', '5', '6', '7'].join('\r') },
      { receiptHeader: null },
      { receiptFooter: 123 },
    ];
    for (const body of badBodies) {
      assertApiError(
        await call('PATCH', PROFILE_PATH(target.outletId), { auth: ownerA.auth, body }),
        400,
        'VALIDATION',
      );
    }
    assert.deepEqual(outletRow(target.outletId), beforeBad);
    assert.equal(auditCount('iam.outlet.update', target.outletId), auditBeforeBad);
  });

  test('[QA-SET-01] Karakter kontrol (NUL 0x00, ESC/POS 0x1B/0x1D, C0/C1) & newline di name/npwpd wajib ditolak 400', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'prof-ctrl');
    const target = createTestOutlet(ID.tenantA);
    const before = outletRow(target.outletId);

    const NUL = String.fromCharCode(0x00);
    const BEL = String.fromCharCode(0x07);
    const BS = String.fromCharCode(0x08);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);

    const payloads = [
      ['NUL di receiptHeader', { receiptHeader: `Kopi${NUL}Nul` }],
      ['NUL di receiptFooter', { receiptFooter: `Terima${NUL}Kasih` }],
      ['NUL di name', { name: `KOTA${NUL}Nul` }],
      ['NUL di npwpd', { npwpd: `123${NUL}456` }],
      ['ESC/POS buka laci (ESC p) di receiptHeader', { receiptHeader: `KOTA${ESC}p\x01\x19\xfa` }],
      ['ESC/POS potong kertas (GS V) di receiptFooter', { receiptFooter: `Thx${GS}V\x01` }],
      ['ESC/POS reset (ESC @) di receiptHeader', { receiptHeader: `${ESC}@KOTA` }],
      ['C0 kontrol BEL/BS/DEL di receiptHeader', { receiptHeader: `A${BEL}${BS}${DEL}B` }],
      ['C1 CSI (U+009B) di receiptFooter', { receiptFooter: `A\u009b31mB` }],
      ['Newline di name satu baris', { name: 'KOTA\nBaris2' }],
      ['CR di npwpd satu baris', { npwpd: '123\r456' }],
    ];

    const failures = [];
    for (const [label, body] of payloads) {
      const r = await call('PATCH', PROFILE_PATH(target.outletId), { auth: ownerA.auth, body });
      if (r.status !== 400 || r.json?.code !== 'VALIDATION') {
        failures.push(`${label}: HTTP ${String(r.status)} ${r.json?.code ?? 'OK'}`);
      }
    }
    assert.deepEqual(
      failures,
      [],
      `[QA-SET-01] karakter kontrol/ESC-POS tidak ditolak 400 VALIDATION:\n  - ${failures.join('\n  - ')}`,
    );
    assert.deepEqual(outletRow(target.outletId), before);
  });

  test('[QA-SET-02] Pemisah baris Unicode (U+2028/U+2029/U+0085) tidak boleh melewati batas 6 baris struk', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'prof-ls');
    const target = createTestOutlet(ID.tenantA);

    const failures = [];
    for (const [label, sep] of [
      ['U+2028 LINE SEPARATOR', '\u2028'],
      ['U+2029 PARAGRAPH SEPARATOR', '\u2029'],
      ['U+0085 NEL', '\u0085'],
    ]) {
      const r = await call('PATCH', PROFILE_PATH(target.outletId), {
        auth: ownerA.auth,
        body: { receiptHeader: Array(7).fill('x').join(sep) },
      });
      if (r.status !== 400 || r.json?.code !== 'VALIDATION') {
        failures.push(`${label}: HTTP ${String(r.status)} ${r.json?.code ?? 'OK'}`);
      }
    }
    assert.deepEqual(
      failures,
      [],
      `[QA-SET-02] pemisah baris Unicode melewati batas 6 baris:\n  - ${failures.join('\n  - ')}`,
    );
  });

  test('Payload HTML/script di teks struk: respons tetap JSON aman dengan header anti-sniff & CSP ketat', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'prof-html');
    const target = createTestOutlet(ID.tenantA);
    const xss = '<script>alert(1)</script><img src=x onerror=alert(1)>';

    const p = await call('PATCH', PROFILE_PATH(target.outletId), {
      auth: ownerA.auth,
      body: { receiptHeader: xss },
    });
    assert.equal(p.status, 200, p.text);
    const g = await call('GET', PROFILE_PATH(target.outletId), { auth: ownerA.auth });
    assert.equal(g.status, 200, g.text);
    assert.match(g.headers.get('content-type') ?? '', /^application\/json\b/i);
    assert.equal(g.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(g.headers.get('x-frame-options'), 'DENY');
    assert.equal(
      g.headers.get('content-security-policy'),
      "default-src 'none'; frame-ancestors 'none'",
    );
    assert.equal(g.headers.get('cache-control'), 'no-store');
    assert.equal(g.json.profile.receiptHeader, xss);
  });

  test('Zona waktu (hanya setup -> selain itu 409) & jam tutup hari (00:00..12:00, berlaku besok, 409 jendela 3 hari)', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'prof-tz');

    // Outlet aktif, temporarily_closed, dan closed: ubah timezone -> 409 OUTLET_NOT_IN_SETUP.
    for (const status of ['active', 'temporarily_closed', 'closed']) {
      const o = createTestOutlet(ID.tenantA, { status, timezone: 'Asia/Jakarta' });
      const before = outletRow(o.outletId);
      const r = await call('PATCH', PROFILE_PATH(o.outletId), {
        auth: ownerA.auth,
        body: { timezone: 'Asia/Makassar' },
      });
      assertApiError(r, 409, 'OUTLET_NOT_IN_SETUP');
      assert.deepEqual(outletRow(o.outletId), before);
      assert.equal(auditCount('iam.outlet.update', o.outletId), 0);

      // Kirim timezone yang sama pada outlet non-setup -> 200 no-op tanpa audit.
      const sameTz = await call('PATCH', PROFILE_PATH(o.outletId), {
        auth: ownerA.auth,
        body: { timezone: 'Asia/Jakarta' },
      });
      assert.equal(sameTz.status, 200, sameTz.text);
      assert.equal(auditCount('iam.outlet.update', o.outletId), 0);
    }

    // Outlet setup: ubah timezone -> 200 + audit.
    const setupOutlet = createTestOutlet(ID.tenantA, { status: 'setup', timezone: 'Asia/Jakarta' });
    const rTzOk = await call('PATCH', PROFILE_PATH(setupOutlet.outletId), {
      auth: ownerA.auth,
      body: { timezone: 'Asia/Jayapura' },
    });
    assert.equal(rTzOk.status, 200, rTzOk.text);
    assert.equal(rTzOk.json.profile.timezone, 'Asia/Jayapura');
    assert.equal(auditCount('iam.outlet.update', setupOutlet.outletId), 1);

    // Zona waktu & jam tutup tidak valid -> 400 VALIDATION.
    for (const badTz of ['UTC', 'Asia/Singapore', 'America/New_York', '', 'Asia/Jakarta ', null]) {
      assertApiError(
        await call('PATCH', PROFILE_PATH(setupOutlet.outletId), {
          auth: ownerA.auth,
          body: { timezone: badTz },
        }),
        400,
        'VALIDATION',
      );
    }
    for (const badCut of [
      '12:01',
      '13:00',
      '23:59',
      '24:00',
      '04:60',
      '4:00',
      '04:00:00',
      '-01:00',
      '04:00 WIB',
      '',
      null,
    ]) {
      assertApiError(
        await call('PATCH', PROFILE_PATH(setupOutlet.outletId), {
          auth: ownerA.auth,
          body: { dayCutoff: badCut },
        }),
        400,
        'VALIDATION',
      );
    }

    // Jam tutup hari berlaku besok (hari berjalan tidak bergeser), PATCH kedua menimpa nilai tertunda.
    // Pakai day_cutoff '00:00' agar local.time >= '00:00' di segala jam lokal sehingga skenario normal deterministik.
    const activeOutlet = createTestOutlet(ID.tenantA, { status: 'active', dayCutoff: '00:00' });
    const p1 = await call('PATCH', PROFILE_PATH(activeOutlet.outletId), {
      auth: ownerA.auth,
      body: { dayCutoff: '06:00' },
    });
    assert.equal(p1.status, 200, p1.text);
    assert.equal(p1.json.profile.dayCutoff, '00:00');
    assert.equal(p1.json.dayCutoffNext?.value, '06:00');
    const firstFrom = p1.json.dayCutoffNext.from;

    const p2 = await call('PATCH', PROFILE_PATH(activeOutlet.outletId), {
      auth: ownerA.auth,
      body: { dayCutoff: '12:00' },
    });
    assert.equal(p2.status, 200, p2.text);
    assert.equal(p2.json.profile.dayCutoff, '00:00');
    assert.deepEqual(p2.json.dayCutoffNext, { value: '12:00', from: firstFrom });

    // Simulasi peralihan sudah mulai berlaku kemarin (masih < 3 hari) -> ubah dayCutoff ditolak 409.
    q(
      `update iam.outlet
          set day_cutoff_next = '03:00',
              day_cutoff_next_from = (current_date - interval '1 day')::date
        where id = ${lit(activeOutlet.outletId)}`,
    );
    const auditBefore409 = auditCount('iam.outlet.update', activeOutlet.outletId);
    const r409 = await call('PATCH', PROFILE_PATH(activeOutlet.outletId), {
      auth: ownerA.auth,
      body: { dayCutoff: '06:00' },
    });
    assertApiError(r409, 409, 'DAY_CUTOFF_RECENTLY_CHANGED');
    assert.match(r409.json.details?.availableFrom ?? '', /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(auditCount('iam.outlet.update', activeOutlet.outletId), auditBefore409);
  });

  test('[QA-SET-03] Memajukan dayCutoff sebelum jam tutup hari berjalan (dini hari) tidak boleh menggeser businessDate berjalan', async (t) => {
    if (guard(t)) return;
    const { businessDay } =
      await import('../../apps/api/dist/modules/core-iam/domain/business-date.js');
    const { planDayCutoff } =
      await import('../../apps/api/dist/modules/core-iam/domain/day-cutoff-plan.js');

    // Pukul 04:30 WIB pada 11 Des 2026 dengan dayCutoff 05:00 -> hari usaha berjalan = 10 Des 2026.
    const now = new Date('2026-12-11T04:30:00+07:00');
    const beforeSchedule = { dayCutoff: '05:00', next: null };
    const beforeDay = businessDay(now, 'Asia/Jakarta', beforeSchedule);
    assert.equal(beforeDay.businessDate, '2026-12-10');

    // Owner memajukan jam tutup ke 00:00 saat hari usaha 10 Des masih berjalan (BR-09-1: hari berjalan tak boleh bergeser).
    const plan = planDayCutoff(beforeSchedule, now, 'Asia/Jakarta', '00:00');
    assert.equal(plan.ok, true);
    assert.deepEqual(plan.schedule.next, { value: '00:00', from: '2026-12-12' });
    const afterDay = businessDay(now, 'Asia/Jakarta', plan.schedule);
    assert.equal(
      afterDay.businessDate,
      beforeDay.businessDate,
      `[QA-SET-03] hari usaha berjalan bergeser retroaktif ${beforeDay.businessDate} -> ${afterDay.businessDate} (from=${plan.schedule.next?.from ?? 'null'})`,
    );
    assert.equal(afterDay.cutoff, '05:00');

    // Transisi hari usaha harus monoton tanpa hari terlewat atau ganda: 10 Des -> 11 Des -> 12 Des -> 13 Des.
    assert.deepEqual(
      businessDay(new Date('2026-12-11T04:59:00+07:00'), 'Asia/Jakarta', plan.schedule),
      {
        businessDate: '2026-12-10',
        cutoff: '05:00',
      },
    );
    assert.deepEqual(
      businessDay(new Date('2026-12-11T05:00:00+07:00'), 'Asia/Jakarta', plan.schedule),
      {
        businessDate: '2026-12-11',
        cutoff: '05:00',
      },
    );
    assert.deepEqual(
      businessDay(new Date('2026-12-11T23:59:00+07:00'), 'Asia/Jakarta', plan.schedule),
      {
        businessDate: '2026-12-11',
        cutoff: '05:00',
      },
    );
    assert.deepEqual(
      businessDay(new Date('2026-12-12T00:00:00+07:00'), 'Asia/Jakarta', plan.schedule),
      {
        businessDate: '2026-12-12',
        cutoff: '00:00',
      },
    );
    const transitions = [];
    const startMs = Date.parse('2026-12-11T04:00:00+07:00');
    for (let h = 0; h <= 50; h += 1) {
      const d = businessDay(
        new Date(startMs + h * 3_600_000),
        'Asia/Jakarta',
        plan.schedule,
      ).businessDate;
      if (transitions.at(-1) !== d) transitions.push(d);
    }
    assert.deepEqual(transitions, ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
  });
});

describe('4. Audit trail (siapa, before/after), balapan paralel, & imutabilitas riwayat', () => {
  test('Perubahan tercatat lengkap di audit; isi sama tanpa audit; balapan paralel FOR UPDATE berantai utuh', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'audit-a');
    const target = createTestOutlet(ID.tenantA);

    // 1. Update shift-settings -> tepat 1 audit dengan pelaku & before/after akurat.
    const u1 = await call('PUT', SHIFT_PATH(target.outletId), {
      auth: ownerA.auth,
      body: BASE_SHIFT,
    });
    assert.equal(u1.status, 200, u1.text);
    assert.equal(auditCount('shift.settings.update', target.shiftSettingsId), 1);
    const a1 = latestAudit('shift.settings.update', target.shiftSettingsId);
    assert.equal(a1.tenantId, ID.tenantA);
    assert.equal(a1.outletId, target.outletId);
    assert.equal(a1.actorUserId, ID.rina);
    assert.equal(a1.entityType, 'shift.outlet_shift_settings');
    assert.equal(a1.result, 'ok');
    assert.equal(a1.before.defaultOpeningFloat, 0);
    assert.equal(a1.after.defaultOpeningFloat, 200_000);

    // PUT isi sama -> 200 tanpa audit baru.
    const uSame = await call('PUT', SHIFT_PATH(target.outletId), {
      auth: ownerA.auth,
      body: BASE_SHIFT,
    });
    assert.equal(uSame.status, 200, uSame.text);
    assert.equal(auditCount('shift.settings.update', target.shiftSettingsId), 1);

    // 2. Balapan 2 PUT paralel dibekukan dengan lock baris -> keduanya 200, 2 baris audit tambahan berantai.
    const lock = await holdLock(
      `select id from shift.outlet_shift_settings where outlet_id = ${lit(target.outletId)} for update`,
    );
    const vA = { ...BASE_SHIFT, defaultOpeningFloat: 310_000 };
    const vB = { ...BASE_SHIFT, defaultOpeningFloat: 420_000 };
    let rA;
    let rB;
    try {
      const pA = call('PUT', SHIFT_PATH(target.outletId), { auth: ownerA.auth, body: vA });
      const pB = call('PUT', SHIFT_PATH(target.outletId), { auth: ownerA.auth, body: vB });
      await waitAppBlocked(2);
      await lock.release();
      [rA, rB] = await Promise.all([pA, pB]);
    } catch (e) {
      await lock.release();
      throw e;
    }
    assert.equal(rA.status, 200, rA.text);
    assert.equal(rB.status, 200, rB.text);
    assert.equal(auditCount('shift.settings.update', target.shiftSettingsId), 3);

    const chain = q(
      `select before->>'defaultOpeningFloat', after->>'defaultOpeningFloat'
         from platform.audit_log
        where action = 'shift.settings.update' and entity_id = ${lit(target.shiftSettingsId)}
        order by id asc`,
    );
    assert.equal(chain.length, 3);
    assert.equal(chain[0][1], chain[1][0], 'rantai audit 1->2 terputus');
    assert.equal(chain[1][1], chain[2][0], 'rantai audit 2->3 terputus');

    // 3. Update profil -> 1 audit before/after; PATCH isi sama -> 0 audit baru; riwayat lama utuh.
    const p1 = await call('PATCH', PROFILE_PATH(target.outletId), {
      auth: ownerA.auth,
      body: { name: 'Kopi Audit 1', receiptHeader: 'Header 1' },
    });
    assert.equal(p1.status, 200, p1.text);
    assert.equal(auditCount('iam.outlet.update', target.outletId), 1);
    const pa1 = latestAudit('iam.outlet.update', target.outletId);
    assert.equal(pa1.tenantId, ID.tenantA);
    assert.equal(pa1.outletId, target.outletId);
    assert.equal(pa1.actorUserId, ID.rina);
    assert.equal(pa1.entityType, 'iam.outlet');
    assert.equal(pa1.after.name, 'Kopi Audit 1');

    const pSame = await call('PATCH', PROFILE_PATH(target.outletId), {
      auth: ownerA.auth,
      body: { name: 'Kopi Audit 1' },
    });
    assert.equal(pSame.status, 200, pSame.text);
    assert.equal(auditCount('iam.outlet.update', target.outletId), 1);

    // Tidak ada token uji yang bocor ke audit_log maupun log API.
    const allAuditDump = q1(
      `select coalesce(string_agg(coalesce(before::text, '') || coalesce(after::text, ''), ' '), '')
         from platform.audit_log
        where entity_id in (${lit(target.shiftSettingsId)}, ${lit(target.outletId)})`,
    );
    for (const tok of issuedTokens) {
      assert.ok(!allAuditDump.includes(tok), 'token bocor ke audit_log');
    }
    if (process.env.E2E_API_LOG) {
      const apiLog = readFileSync(process.env.E2E_API_LOG, 'utf8');
      for (const tok of issuedTokens) {
        assert.ok(!apiLog.includes(tok), 'token bocor ke log API');
      }
    }
  });

  test('Imutabilitas riwayat: role app ditolak UPDATE/DELETE platform.audit_log & DELETE tabel setelan', async (t) => {
    if (appDbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'immut-a');
    const target = createTestOutlet(ID.tenantA);

    const u = await call('PUT', SHIFT_PATH(target.outletId), {
      auth: ownerA.auth,
      body: BASE_SHIFT,
    });
    assert.equal(u.status, 200, u.text);
    const auditRow = latestAudit('shift.settings.update', target.shiftSettingsId);
    assert.ok(auditRow?.id);

    // Role `app` (dengan konteks tenant A yang sah) tidak boleh mengubah atau menghapus baris audit.
    const updErr = qAppErr(
      `update platform.audit_log set after = '{"tampered":true}'::jsonb where id = ${lit(auditRow.id)}`,
      ID.tenantA,
    );
    assert.match(updErr ?? '', /permission denied/i, `UPDATE audit_log harus ditolak: ${updErr}`);

    const delAuditErr = qAppErr(
      `delete from platform.audit_log where id = ${lit(auditRow.id)}`,
      ID.tenantA,
    );
    assert.match(
      delAuditErr ?? '',
      /permission denied/i,
      `DELETE audit_log harus ditolak: ${delAuditErr}`,
    );

    // Role `app` juga tidak boleh DELETE baris setelan shift maupun outlet.
    const delShiftErr = qAppErr(
      `delete from shift.outlet_shift_settings where outlet_id = ${lit(target.outletId)}`,
      ID.tenantA,
    );
    assert.match(delShiftErr ?? '', /permission denied/i);

    const delOutletErr = qAppErr(
      `delete from iam.outlet where id = ${lit(target.outletId)}`,
      ID.tenantA,
    );
    assert.match(delOutletErr ?? '', /permission denied/i);

    // Bukti baris audit tetap utuh pasca-percobaan mutasi.
    assert.deepEqual(latestAudit('shift.settings.update', target.shiftSettingsId), auditRow);
  });
});

describe('5. RLS langsung sebagai role app (NOBYPASSRLS)', () => {
  test('Query langsung sebagai role app: tanpa konteks / UUID nol / tenant lain melihat 0 baris & gagal tulis silang', async (t) => {
    if (appDbGuard(t)) return;

    // Pastikan role `app` benar-benar bukan superuser dan tidak punya BYPASSRLS.
    const [rolSuper, rolBypass] = q(
      "select rolsuper, rolbypassrls from pg_roles where rolname = 'app'",
    )[0];
    assert.equal(rolSuper, 'f', 'role app tidak boleh superuser');
    assert.equal(rolBypass, 'f', 'role app tidak boleh BYPASSRLS');

    // Pastikan kedua tenant memiliki minimal 1 baris audit setelan untuk diuji lewat RLS.
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'rls-a');
    const ownerB = await loginBackoffice(ID.tenantB, ID.andi, 'rls-b');
    const outA = createTestOutlet(ID.tenantA);
    const outB = createTestOutlet(ID.tenantB);
    assert.equal(
      (await call('PUT', SHIFT_PATH(outA.outletId), { auth: ownerA.auth, body: BASE_SHIFT }))
        .status,
      200,
    );
    assert.equal(
      (await call('PUT', SHIFT_PATH(outB.outletId), { auth: ownerB.auth, body: BASE_SHIFT }))
        .status,
      200,
    );

    const tables = [
      'shift.outlet_shift_settings',
      'iam.outlet',
      'platform.audit_log',
      'pos.outlet_tax_settings',
    ];

    for (const tbl of tables) {
      // Tanpa app.tenant_id -> 0 baris.
      assert.equal(qApp(`select count(*) from ${tbl}`)[0]?.[0], '0', `${tbl} bocor tanpa tenant`);
      // UUID nol -> 0 baris.
      assert.equal(
        qApp(`select count(*) from ${tbl}`, ZERO_UUID)[0]?.[0],
        '0',
        `${tbl} bocor di UUID nol`,
      );
      // Konteks tenant A melihat baris A (>0) dan 0 baris tenant B.
      assert.ok(
        Number(
          qApp(
            `select count(*) from ${tbl} where tenant_id = ${lit(ID.tenantA)}`,
            ID.tenantA,
          )[0]?.[0],
        ) > 0,
        `${tbl} kosong untuk tenant A`,
      );
      assert.equal(
        qApp(
          `select count(*) from ${tbl} where tenant_id = ${lit(ID.tenantB)}`,
          ID.tenantA,
        )[0]?.[0],
        '0',
        `${tbl} bocor baris B di konteks A`,
      );
      // Konteks tenant B melihat 0 baris tenant A.
      assert.equal(
        qApp(
          `select count(*) from ${tbl} where tenant_id = ${lit(ID.tenantA)}`,
          ID.tenantB,
        )[0]?.[0],
        '0',
        `${tbl} bocor baris A di konteks B`,
      );
    }

    // Cross-tenant UPDATE oleh app (konteks A menarget outlet B) -> 0 baris terubah.
    const beforeShiftB = shiftRow(outB.outletId);
    const beforeProfB = outletRow(outB.outletId);
    qApp(
      `update shift.outlet_shift_settings set default_opening_float = 999999 where outlet_id = ${lit(outB.outletId)}`,
      ID.tenantA,
    );
    qApp(`update iam.outlet set name = 'RLS Bypass' where id = ${lit(outB.outletId)}`, ID.tenantA);
    assert.deepEqual(shiftRow(outB.outletId), beforeShiftB, 'RLS gagal cegah UPDATE shift B');
    assert.deepEqual(outletRow(outB.outletId), beforeProfB, 'RLS gagal cegah UPDATE outlet B');

    // Cross-tenant INSERT oleh app (konteks A menyisipkan tenant_id = B) -> ditolak WITH CHECK.
    const insShiftErr = qAppErr(
      `insert into shift.outlet_shift_settings (id, tenant_id, outlet_id)
       values (${lit(uuidv7())}, ${lit(ID.tenantB)}, ${lit(uuidv7())})`,
      ID.tenantA,
    );
    assert.match(insShiftErr ?? '', /row-level security policy/i);

    const insOutletErr = qAppErr(
      `insert into iam.outlet (id, tenant_id, code, name)
       values (${lit(uuidv7())}, ${lit(ID.tenantB)}, ${lit(randCode())}, 'Cross')`,
      ID.tenantA,
    );
    assert.match(insOutletErr ?? '', /row-level security policy/i);

    const insAuditErr = qAppErr(
      `insert into platform.audit_log (id, tenant_id, action, result, entity_type, entity_id)
       values (${lit(uuidv7())}, ${lit(ID.tenantB)}, 'shift.settings.update', 'ok', 'shift.outlet_shift_settings', ${lit(uuidv7())})`,
      ID.tenantA,
    );
    assert.match(insAuditErr ?? '', /row-level security policy/i);
  });
});
