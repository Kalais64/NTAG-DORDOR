// CORE_IAM-010 · uji keamanan izin per outlet backoffice (`@PermissionScope`, `BackofficeAuthorizer`,
// pemindai metadata route fail-closed) terhadap API BERJALAN + probe app NestJS/Fastify nyata (role `app` + RLS).
// Cakupan:
//   1. Manipulasi `outletId` di path: outlet tenant lain / UUID acak / nol / bukan UUID / SQLi / kapital → 404
//      identik (tanpa bocor keberadaan); outlet tenant sendiri tanpa izin → 403; urutan cek status user (401)
//   2. `outletId` dari body / query / header / klaim JWT ekstra diabaikan (hanya path); body strict 400
//   3. Pencabutan izin (`role_permission`, `user_outlet_role`) berlaku instan pada request berikutnya (token sama,
//      tanpa cache), termasuk uji balapan terkunci deterministik (`holdLock`)
//   4. Isolasi lintas cakupan (`tenant` vs `outlet` vs `any_outlet` termasuk izin tersebar / override `NULL`) &
//      urutan `@RequiresModule` (404 lintas tenant → 403 `MODULE_INACTIVE` → 403 `FORBIDDEN` → 200)
//   5. Pemindai metadata route fail-closed (`route-metadata.js`) + penolakan runtime 403 untuk route backoffice
//      tanpa cakupan / salah konfigurasi / warisan kelas induk / `backoffice_refresh`
//   6. RLS role `app` (NOBYPASSRLS) pada tabel izin/outlet/modul + verifikasi log `authz.denied` & 0 bocor token
//
// Env: `./lib/e1-client.mjs` + `./lib/pg-admin.mjs` (`E2E_DB_URL`, `E2E_APP_DB_URL`, `E2E_PSQL`)
//      Opsional: `E2E_AUTH_JWT_KEYS` (penandatanganan JWT uji untuk klaim ekstra `oid` & probe app),
//      `E2E_API_LOG` (verifikasi log `authz.denied` & 0 kebocoran token).
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, describe, test } from 'node:test';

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
import {
  ZERO_UUID,
  boMe,
  boSession,
  createAccount,
  createUser,
  signTestJwt,
} from './lib/bo-fixture.mjs';
import { APP_DB, DB, holdLock, lit, q, q1, waitAppBlocked } from './lib/pg-admin.mjs';

setupApiProbe(['kota', 'sinar']);

const DIST_API = new URL('../../apps/api/dist/', import.meta.url);
const API_PKG = new URL('../../apps/api/package.json', import.meta.url);

// ---------- Helper DB & fixture runtime (tanpa rahasia statis, bersih di `after`) ----------

const createdUsers = [];
const createdAccounts = [];
const createdRoles = [];
const cleanupFns = [];

const needDb = (t) => {
  if (guard(t)) return true;
  if (!DB) return (t.skip('E2E_DB_URL kosong'), true);
  return false;
};

const needAppDb = (t) => {
  if (needDb(t)) return true;
  if (!APP_DB) return (t.skip('E2E_APP_DB_URL kosong'), true);
  return false;
};

const needDist = (t) => {
  if (!existsSync(new URL('./app.module.js', DIST_API))) {
    t.skip('apps/api/dist belum dibuild (jalankan build @seduhin/api)');
    return true;
  }
  return false;
};

function createRole(tenantId, code, permissions = []) {
  const roleId = uuidv7();
  q(
    `insert into iam.role (id, tenant_id, code, name)
     values (${lit(roleId)}, ${lit(tenantId)}, ${lit(code)}, ${lit(`QA ${code}`)})`,
  );
  createdRoles.push(roleId);
  for (const perm of permissions) {
    q(
      `insert into iam.role_permission (id, tenant_id, role_id, permission)
       values (${lit(uuidv7())}, ${lit(tenantId)}, ${lit(roleId)}, ${lit(perm)})`,
    );
  }
  return roleId;
}

function assignRole(tenantId, userId, roleCode, outletId) {
  const oidSql = outletId === null ? 'null' : lit(outletId);
  q(
    `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
       select ${lit(uuidv7())}, tenant_id, ${lit(userId)}, id, ${oidSql}
         from iam.role where tenant_id = ${lit(tenantId)} and code = ${lit(roleCode)}`,
  );
}

function setRolePermission(tenantId, roleCode, permission, enabled) {
  if (enabled) {
    q(
      `insert into iam.role_permission (id, tenant_id, role_id, permission)
         select ${lit(uuidv7())}, tenant_id, id, ${lit(permission)}
           from iam.role where tenant_id = ${lit(tenantId)} and code = ${lit(roleCode)}
       on conflict do nothing`,
    );
  } else {
    q(
      `delete from iam.role_permission p using iam.role r
        where r.id = p.role_id and r.tenant_id = ${lit(tenantId)}
          and r.code = ${lit(roleCode)} and p.permission = ${lit(permission)}`,
    );
  }
}

async function createBoActor(tenantId, name, assignments, tag) {
  const userId = createUser(tenantId, name);
  createdUsers.push(userId);
  for (const [roleCode, outletId] of assignments) {
    assignRole(tenantId, userId, roleCode, outletId);
  }
  const acc = await createAccount([[tenantId, userId]], { tag });
  createdAccounts.push(acc.id);
  const session = await boSession(acc);
  return { userId, acc, session, auth: `Bearer ${session.accessToken}` };
}

const auditCount = (action, outletId) =>
  Number(
    q1(
      `select count(*) from platform.audit_log
        where action = ${lit(action)} and outlet_id = ${lit(outletId)}`,
    ),
  );

const totalAudits = () => Number(q1('select count(*) from platform.audit_log'));

const readOutletProfileRow = (outletId) =>
  q(`select name, receipt_header, receipt_footer from iam.outlet where id = ${lit(outletId)}`)[0];

const readShiftSettingsRow = (outletId) =>
  q(
    `select default_opening_float, cash_variance_tolerance, cash_out_approval_limit,
            blind_close, day_auto_close_delay_minutes
       from shift.outlet_shift_settings where outlet_id = ${lit(outletId)}`,
  )[0];

const VALID_SHIFT_BODY = {
  defaultOpeningFloat: 200_000,
  cashVarianceTolerance: 5_000,
  cashOutApprovalLimit: 50_000,
  blindClose: false,
  dayAutoCloseDelayMinutes: 30,
};

// ---------- Helper probe app NestJS/Fastify nyata (tanpa mock, Postgres role `app` + RLS) ----------

let probeApp;
let probeTokens;
const probeCleanups = [];

async function getProbeApp() {
  if (probeApp) return { app: probeApp, tokens: probeTokens };
  const req = createRequire(API_PKG);
  req('reflect-metadata');
  const { Body, Controller, Get, HttpCode, Inject, Module, Post, Put } = req('@nestjs/common');
  const { appModule } = await import(new URL('./app.module.js', DIST_API));
  const { loadApiConfig } = await import(new URL('./platform/config/api-config.js', DIST_API));
  const { createApp } = await import(new URL('./platform/http/create-app.js', DIST_API));
  const { ApiException } = await import(new URL('./platform/http/api-exception.js', DIST_API));
  const { RequiresModule } = await import(new URL('./platform/modules/index.js', DIST_API));
  const { TenantDb } = await import(new URL('./platform/tenancy/with-tenant.js', DIST_API));
  const { CoreIam } = await import(new URL('./modules/core-iam/index.js', DIST_API));
  const {
    AuthSchemes,
    CurrentBackoffice,
    CurrentOutlet,
    PermissionScope,
    RequiresPermission,
    TokenService,
  } = await import(new URL('./platform/auth/index.js', DIST_API));

  const P_VIEW = 'iam.outlet.settings.view';
  const P_UNLOCK = 'iam.pin.unlock';
  const P_ORDER = 'pos.order.create';

  const decorateMethod = (cls, method, decorators) => {
    const desc = Object.getOwnPropertyDescriptor(cls.prototype, method);
    for (const d of decorators) d(cls.prototype, method, desc);
  };

  class SecProbeController {
    constructor(db) {
      this.db = db;
    }

    tenantOnly() {
      return { scope: 'tenant', ok: true };
    }

    anyOutletScattered() {
      return { scope: 'any_outlet', ok: true };
    }

    async anyOutletNarrowed(principal, body) {
      const permitted = await this.db.withTenant(principal.ctx, (tx) =>
        CoreIam.permittedOutlets(tx, principal.userId ?? '', P_UNLOCK),
      );
      if (!permitted.includes(body?.outletId)) {
        throw new ApiException('FORBIDDEN', 'Tidak berizin untuk aksi ini');
      }
      return { permitted };
    }

    outletKds(o) {
      return { outletId: o.id };
    }

    noScope() {
      return { ok: true };
    }

    scopeOnly() {
      return { ok: true };
    }

    missingParam() {
      return { ok: true };
    }

    moduleWithTenantScope() {
      return { ok: true };
    }

    refreshWithPerm() {
      return { ok: true };
    }
  }

  Controller('sec-iam010-probe')(SecProbeController);
  AuthSchemes('backoffice')(SecProbeController);
  Inject(TenantDb)(SecProbeController, undefined, 0);

  decorateMethod(SecProbeController, 'tenantOnly', [
    Get('tenant-only'),
    RequiresPermission(P_VIEW),
    PermissionScope({ scope: 'tenant' }),
  ]);

  decorateMethod(SecProbeController, 'anyOutletScattered', [
    Get('any-outlet-scattered'),
    RequiresPermission(P_UNLOCK, P_ORDER),
    PermissionScope({ scope: 'any_outlet' }),
  ]);

  decorateMethod(SecProbeController, 'anyOutletNarrowed', [
    Post('any-outlet-narrowed'),
    HttpCode(200),
    RequiresPermission(P_UNLOCK),
    PermissionScope({ scope: 'any_outlet' }),
  ]);
  CurrentBackoffice()(SecProbeController.prototype, 'anyOutletNarrowed', 0);
  Body()(SecProbeController.prototype, 'anyOutletNarrowed', 1);

  decorateMethod(SecProbeController, 'outletKds', [
    Put('outlets/:outletId/kds'),
    RequiresPermission(P_VIEW),
    PermissionScope({ scope: 'outlet', outletParam: 'outletId' }),
    RequiresModule('MOD_KDS'),
  ]);
  CurrentOutlet()(SecProbeController.prototype, 'outletKds', 0);

  decorateMethod(SecProbeController, 'noScope', [Get('no-scope'), RequiresPermission(P_VIEW)]);

  decorateMethod(SecProbeController, 'scopeOnly', [
    Get('scope-only'),
    PermissionScope({ scope: 'tenant' }),
  ]);

  decorateMethod(SecProbeController, 'missingParam', [
    Get('outlets/:id/wrong-param'),
    RequiresPermission(P_VIEW),
    PermissionScope({ scope: 'outlet', outletParam: 'outletId' }),
  ]);

  decorateMethod(SecProbeController, 'moduleWithTenantScope', [
    Get('module-tenant'),
    RequiresPermission(P_VIEW),
    PermissionScope({ scope: 'tenant' }),
    RequiresModule('MOD_KDS'),
  ]);

  decorateMethod(SecProbeController, 'refreshWithPerm', [
    Post('refresh-perm'),
    HttpCode(200),
    AuthSchemes('backoffice_refresh'),
    RequiresPermission(P_VIEW),
    PermissionScope({ scope: 'tenant' }),
  ]);

  // Controller turunan (inheritance): route warisan tanpa @PermissionScope harus tetap 403 saat runtime.
  class InheritedBaseController {
    inheritedNoScope() {
      return { ok: true };
    }
  }
  decorateMethod(InheritedBaseController, 'inheritedNoScope', [
    Get('inherited-no-scope'),
    AuthSchemes('backoffice'),
    RequiresPermission(P_VIEW),
  ]);
  class InheritedSubController extends InheritedBaseController {}
  Controller('sec-iam010-inherited')(InheritedSubController);

  class SecProbeModule {
    readonly = true;
  }
  Module({ controllers: [SecProbeController, InheritedSubController] })(SecProbeModule);

  const authKeys =
    process.env.E2E_AUTH_JWT_KEYS ||
    `sec-probe-1:${generateKeyPairSync('ed25519')
      .privateKey.export({ type: 'pkcs8', format: 'der' })
      .toString('base64')}`;
  const hmacKey = process.env.E2E_LOGIN_LOG_HMAC_KEY || randomBytes(32).toString('base64');

  const cfg = loadApiConfig({
    DATABASE_URL: APP_DB,
    AUTH_JWT_KEYS: authKeys,
    LOGIN_LOG_HMAC_KEY: hmacKey,
    OUTBOX_RELAY: 'off',
    OUTBOX_WORKER: 'off',
  });
  probeApp = await createApp(appModule(cfg, { extraImports: [SecProbeModule] }), {
    corsOrigins: [],
    logger: false,
  });
  probeTokens = probeApp.get(TokenService);
  probeCleanups.push(() => probeApp.close());
  return { app: probeApp, tokens: probeTokens };
}

async function probeInject(app, method, path, { auth, body, headers = {} } = {}) {
  const res = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url: `/api${path}`,
      headers: {
        ...(auth ? { authorization: auth } : {}),
        ...headers,
      },
      ...(body !== undefined ? { payload: body } : {}),
    });
  let json;
  try {
    json = res.body ? JSON.parse(res.body) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.statusCode, body: res.body, text: res.body, json };
}

after(async () => {
  for (const fn of [...cleanupFns].reverse()) {
    try {
      await fn();
    } catch {
      // tetap lanjutkan cleanup lain
    }
  }
  for (const fn of [...probeCleanups].reverse()) {
    try {
      await fn();
    } catch {
      // abaikan galat penutupan
    }
  }
  if (DB) {
    for (const id of createdAccounts) {
      try {
        q(`delete from iam.auth_session where account_id = ${lit(id)}`);
        q(`delete from platform.user_tenant_membership where account_id = ${lit(id)}`);
        q(`delete from platform.account where id = ${lit(id)}`);
      } catch {
        // lanjutkan cleanup
      }
    }
    for (const id of createdUsers) {
      try {
        q(`delete from iam.user_outlet_role where user_id = ${lit(id)}`);
        q(`delete from iam."user" where id = ${lit(id)}`);
      } catch {
        // lanjutkan cleanup
      }
    }
    for (const id of createdRoles) {
      try {
        q(`delete from iam.role where id = ${lit(id)}`);
      } catch {
        // lanjutkan cleanup
      }
    }
  }
});

// =================================================================================================
// 1. Manipulasi `outletId` di path (API live: `/outlets/:outletId/profile` & `/shift-settings`)
// =================================================================================================

describe('CORE_IAM-010 · manipulasi outletId di path (API live)', () => {
  test('outlet tenant lain, UUID acak, UUID nol, bukan UUID, SQLi, & kapital tenant lain → 404 byte-identik', async (t) => {
    if (needDb(t)) return;
    const ownerA = await createBoActor(ID.tenantA, 'QA Owner A', [['owner', null]], 'iam010-owna');
    const mgrA = await createBoActor(
      ID.tenantA,
      'QA Mgr SNP',
      [['manager', ID.outletA]],
      'iam010-mgra',
    );
    const ownerB = await createBoActor(ID.tenantB, 'QA Owner B', [['owner', null]], 'iam010-ownb');

    const auditsBefore = totalAudits();
    const probesA = [
      ID.outletB,
      ID.outletB.toUpperCase(),
      uuidv7(),
      ZERO_UUID,
      'bukan-uuid',
      ID.outletB.replaceAll('-', ''),
      `%7B${ID.outletB}%7D`,
      `${ID.outletB}%20`,
      encodeURIComponent("' OR 1=1--"),
      encodeURIComponent(`../${ID.outletB}`),
    ];

    const bodies = new Set();
    for (const target of probesA) {
      for (const reqSpec of [
        ['GET', `/outlets/${target}/profile`, ownerA.auth, undefined],
        ['PATCH', `/outlets/${target}/profile`, ownerA.auth, { name: 'Ubah Palsu' }],
        ['GET', `/outlets/${target}/profile`, mgrA.auth, undefined],
        ['GET', `/outlets/${target}/shift-settings`, ownerA.auth, undefined],
        ['PUT', `/outlets/${target}/shift-settings`, ownerA.auth, VALID_SHIFT_BODY],
      ]) {
        const [method, path, auth, body] = reqSpec;
        const r = await call(method, path, { auth, body });
        assertApiError(r, 404, 'NOT_FOUND');
        bodies.add(r.text);
      }
    }
    assert.equal(bodies.size, 1, `body 404 harus byte-identik: ${[...bodies].join(' | ')}`);

    // Sebaliknya: Owner tenant B memindai outlet tenant A (SNP & KMG) → 404 identik; outlet B sendiri → 200.
    for (const target of [ID.outletA, ID.outletAKmg, ID.outletA.toUpperCase()]) {
      const r1 = await call('GET', `/outlets/${target}/profile`, { auth: ownerB.auth });
      const r2 = await call('GET', `/outlets/${target}/shift-settings`, { auth: ownerB.auth });
      assertApiError(r1, 404, 'NOT_FOUND');
      assertApiError(r2, 404, 'NOT_FOUND');
      assert.ok(bodies.has(r1.text), 'body 404 lintas tenant B→A harus identik');
      assert.ok(bodies.has(r2.text), 'body 404 lintas tenant B→A (shift) harus identik');
    }
    const okB = await call('GET', `/outlets/${ID.outletB}/profile`, { auth: ownerB.auth });
    assert.equal(okB.status, 200, okB.text);
    assert.equal(totalAudits(), auditsBefore, 'probe 404 tidak boleh menulis audit_log');
  });

  test('outlet tenant sendiri tanpa izin → 403 (termasuk UUID kapital, override per outlet, baca vs tulis)', async (t) => {
    if (needDb(t)) return;
    const ownerA = await createBoActor(ID.tenantA, 'QA Own2', [['owner', null]], 'iam010-own2');
    const mgrSnp = await createBoActor(
      ID.tenantA,
      'QA Mgr2',
      [['manager', ID.outletA]],
      'iam010-mgr2',
    );
    const kasirSnp = await createBoActor(
      ID.tenantA,
      'QA Ksr2',
      [['kasir', ID.outletA]],
      'iam010-ksr2',
    );
    // Wati: Owner semua outlet (NULL) tetapi dipersempit menjadi Kasir khusus KMG.
    const narrowedOwner = await createBoActor(
      ID.tenantA,
      'QA Narrow',
      [
        ['owner', null],
        ['kasir', ID.outletAKmg],
      ],
      'iam010-nrw',
    );

    // Manager SNP: SNP baca 200 (canEdit: false), UUID kapital tetap 200; tulis (Owner-only) → 403.
    const rMgrSnpProf = await call('GET', `/outlets/${ID.outletA}/profile`, { auth: mgrSnp.auth });
    assert.equal(rMgrSnpProf.status, 200, rMgrSnpProf.text);
    assert.equal(rMgrSnpProf.json.canEdit, false);

    const rMgrSnpUpper = await call('GET', `/outlets/${ID.outletA.toUpperCase()}/profile`, {
      auth: mgrSnp.auth,
    });
    assert.equal(rMgrSnpUpper.status, 200, rMgrSnpUpper.text);

    const rMgrSnpShift = await call('GET', `/outlets/${ID.outletA}/shift-settings`, {
      auth: mgrSnp.auth,
    });
    assert.equal(rMgrSnpShift.status, 200, rMgrSnpShift.text);
    assert.equal(rMgrSnpShift.json.canEdit, false);

    assertApiError(
      await call('PATCH', `/outlets/${ID.outletA}/profile`, {
        auth: mgrSnp.auth,
        body: { name: 'Tidak Boleh' },
      }),
      403,
      'FORBIDDEN',
    );
    assertApiError(
      await call('PUT', `/outlets/${ID.outletA}/shift-settings`, {
        auth: mgrSnp.auth,
        body: VALID_SHIFT_BODY,
      }),
      403,
      'FORBIDDEN',
    );

    // Manager SNP ke KMG (baik lowercase maupun UPPERCASE) → 403 FORBIDDEN.
    for (const kmg of [ID.outletAKmg, ID.outletAKmg.toUpperCase()]) {
      assertApiError(
        await call('GET', `/outlets/${kmg}/profile`, { auth: mgrSnp.auth }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('PATCH', `/outlets/${kmg}/profile`, {
          auth: mgrSnp.auth,
          body: { name: 'Serang KMG' },
        }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('GET', `/outlets/${kmg}/shift-settings`, { auth: mgrSnp.auth }),
        403,
        'FORBIDDEN',
      );
      assertApiError(
        await call('PUT', `/outlets/${kmg}/shift-settings`, {
          auth: mgrSnp.auth,
          body: VALID_SHIFT_BODY,
        }),
        403,
        'FORBIDDEN',
      );
    }

    // Kasir SNP: tanpa iam.outlet.settings.view → 403 di SNP maupun KMG.
    assertApiError(
      await call('GET', `/outlets/${ID.outletA}/profile`, { auth: kasirSnp.auth }),
      403,
      'FORBIDDEN',
    );
    assertApiError(
      await call('GET', `/outlets/${ID.outletA}/shift-settings`, { auth: kasirSnp.auth }),
      403,
      'FORBIDDEN',
    );

    // Owner dipersempit jadi Kasir di KMG: SNP 200 (canEdit: true), KMG 403 (baca maupun tulis).
    const rNrwSnp = await call('GET', `/outlets/${ID.outletA}/profile`, {
      auth: narrowedOwner.auth,
    });
    assert.equal(rNrwSnp.status, 200, rNrwSnp.text);
    assert.equal(rNrwSnp.json.canEdit, true);
    assertApiError(
      await call('GET', `/outlets/${ID.outletAKmg}/profile`, { auth: narrowedOwner.auth }),
      403,
      'FORBIDDEN',
    );
    assertApiError(
      await call('PATCH', `/outlets/${ID.outletAKmg}/profile`, {
        auth: narrowedOwner.auth,
        body: { name: 'Override Bypass' },
      }),
      403,
      'FORBIDDEN',
    );
    assertApiError(
      await call('GET', `/outlets/${ID.outletAKmg}/shift-settings`, { auth: narrowedOwner.auth }),
      403,
      'FORBIDDEN',
    );

    // Owner murni: KMG 200 (canEdit: true).
    const rOwnKmg = await call('GET', `/outlets/${ID.outletAKmg}/profile`, { auth: ownerA.auth });
    assert.equal(rOwnKmg.status, 200, rOwnKmg.text);
    assert.equal(rOwnKmg.json.canEdit, true);
  });

  test('isolasi skema token (PIN/Device/refresh/palsu) & user disabled → 401 sebelum resolveOutlet', async (t) => {
    if (needDb(t)) return;
    const ownerA = await createBoActor(ID.tenantA, 'QA Own3', [['owner', null]], 'iam010-own3');
    const pinRina = await bearer(T.kota, ID.rina, PIN.rina);
    const attackerKey = generateKeyPairSync('ed25519').privateKey;
    const now = Math.floor(Date.now() / 1000);
    const fakePayload = {
      kind: 'backoffice',
      sub: ownerA.userId,
      tid: ID.tenantA,
      aid: ownerA.acc.id,
      iat: now,
      exp: now + 900,
    };
    const algNone = `${b64url({ alg: 'none' })}.${b64url(fakePayload)}.`;
    const wrongKeyIn = `${b64url({ alg: 'EdDSA', kid: 'k1' })}.${b64url(fakePayload)}`;
    const wrongKeyJwt = `${wrongKeyIn}.${sign(null, Buffer.from(wrongKeyIn), attackerKey).toString('base64url')}`;

    const badAuths = [
      undefined,
      pinRina,
      `Device ${T.kota}`,
      `Bearer ${ownerA.session.refreshToken}`,
      `Bearer ${algNone}`,
      `Bearer ${wrongKeyJwt}`,
    ];
    for (const auth of badAuths) {
      assertApiError(
        await call('GET', `/outlets/${ID.outletA}/profile`, { auth }),
        401,
        'UNAUTHENTICATED',
      );
      assertApiError(
        await call('GET', `/outlets/${ID.outletA}/shift-settings`, { auth }),
        401,
        'UNAUTHENTICATED',
      );
    }

    // User dinonaktifkan mid-session → 401 bahkan saat path menunjuk outlet tenant lain / UUID acak (tak bisa probe).
    q(`update iam."user" set status = 'disabled' where id = ${lit(ownerA.userId)}`);
    try {
      for (const target of [ID.outletA, ID.outletB, uuidv7()]) {
        assertApiError(
          await call('GET', `/outlets/${target}/profile`, { auth: ownerA.auth }),
          401,
          'UNAUTHENTICATED',
        );
      }
    } finally {
      q(`update iam."user" set status = 'active' where id = ${lit(ownerA.userId)}`);
    }
  });
});

// =================================================================================================
// 2. `outletId` dari body / query / header / klaim JWT diabaikan (hanya path)
// =================================================================================================

describe('CORE_IAM-010 · outletId dari body/query/header/token diabaikan', () => {
  test('lure & decoy outletId di query/header/body tidak pernah mengalihkan izin maupun sasaran tulis', async (t) => {
    if (needDb(t)) return;
    const ownerA = await createBoActor(ID.tenantA, 'QA Own4', [['owner', null]], 'iam010-own4');
    const mgrSnp = await createBoActor(
      ID.tenantA,
      'QA Mgr4',
      [['manager', ID.outletA]],
      'iam010-mgr4',
    );

    const snpProfBefore = readOutletProfileRow(ID.outletA);
    const kmgProfBefore = readOutletProfileRow(ID.outletAKmg);
    const snpShiftBefore = readShiftSettingsRow(ID.outletA);
    const kmgShiftBefore = readShiftSettingsRow(ID.outletAKmg);

    // Lure: Manager SNP mencoba menembus KMG dengan menyisipkan outletId=SNP di query, header, & body → tetap 403!
    const lureHeaders = {
      'x-outlet-id': ID.outletA,
      'outlet-id': ID.outletA,
      'x-tenant-id': ID.tenantA,
    };
    assertApiError(
      await call('GET', `/outlets/${ID.outletAKmg}/profile?outletId=${ID.outletA}`, {
        auth: mgrSnp.auth,
        headers: lureHeaders,
      }),
      403,
      'FORBIDDEN',
    );
    assertApiError(
      await call('PATCH', `/outlets/${ID.outletAKmg}/profile?outletId=${ID.outletA}`, {
        auth: mgrSnp.auth,
        headers: lureHeaders,
        body: { name: 'Lure Attack', outletId: ID.outletA },
      }),
      403,
      'FORBIDDEN',
    );
    assertApiError(
      await call('PUT', `/outlets/${ID.outletAKmg}/shift-settings?outletId=${ID.outletA}`, {
        auth: mgrSnp.auth,
        headers: lureHeaders,
        body: { ...VALID_SHIFT_BODY, outletId: ID.outletA },
      }),
      403,
      'FORBIDDEN',
    );
    // Lure ke outlet tenant B → tetap 404 (bukan 400/403)!
    assertApiError(
      await call('PATCH', `/outlets/${ID.outletB}/profile?outletId=${ID.outletA}`, {
        auth: ownerA.auth,
        headers: lureHeaders,
        body: { name: 'Cross Tenant Lure', outletId: ID.outletA },
      }),
      404,
      'NOT_FOUND',
    );

    // Body strict: Owner A mengirim field asing outletId/tenantId ke outlet yang sah → 400 VALIDATION, tanpa mutasi.
    assertApiError(
      await call('PATCH', `/outlets/${ID.outletA}/profile`, {
        auth: ownerA.auth,
        body: { receiptFooter: 'Extra Body', outletId: ID.outletAKmg },
      }),
      400,
      'VALIDATION',
    );
    assertApiError(
      await call('PUT', `/outlets/${ID.outletA}/shift-settings`, {
        auth: ownerA.auth,
        body: { ...VALID_SHIFT_BODY, outletId: ID.outletAKmg },
      }),
      400,
      'VALIDATION',
    );
    assert.deepEqual(readOutletProfileRow(ID.outletA), snpProfBefore);
    assert.deepEqual(readOutletProfileRow(ID.outletAKmg), kmgProfBefore);

    // Decoy query + header saat Owner A mengubah SNP: hanya SNP yang berubah, KMG tidak tersentuh!
    const decoyHeaders = {
      'x-outlet-id': ID.outletAKmg,
      'outlet-id': ID.outletAKmg,
      'x-tenant-id': ID.tenantB,
    };
    const origFooter = snpProfBefore[2];
    const markerFooter = `QA-IAM010-${randomBytes(3).toString('hex')}`;
    const profAuditsSnpBefore = auditCount('iam.outlet.update', ID.outletA);
    const profAuditsKmgBefore = auditCount('iam.outlet.update', ID.outletAKmg);
    try {
      const rProf = await call(
        'PATCH',
        `/outlets/${ID.outletA}/profile?outletId=${ID.outletAKmg}`,
        {
          auth: ownerA.auth,
          headers: decoyHeaders,
          body: { receiptFooter: markerFooter },
        },
      );
      assert.equal(rProf.status, 200, rProf.text);
      assert.equal(readOutletProfileRow(ID.outletA)[2], markerFooter);
      assert.deepEqual(
        readOutletProfileRow(ID.outletAKmg),
        kmgProfBefore,
        'KMG tidak boleh tersentuh',
      );
      assert.equal(auditCount('iam.outlet.update', ID.outletA), profAuditsSnpBefore + 1);
      assert.equal(auditCount('iam.outlet.update', ID.outletAKmg), profAuditsKmgBefore);

      const newFloat = Number(snpShiftBefore[0]) === 250_000 ? 300_000 : 250_000;
      const shiftAuditsSnpBefore = auditCount('shift.settings.update', ID.outletA);
      const shiftAuditsKmgBefore = auditCount('shift.settings.update', ID.outletAKmg);
      const rShift = await call(
        'PUT',
        `/outlets/${ID.outletA}/shift-settings?outletId=${ID.outletAKmg}`,
        {
          auth: ownerA.auth,
          headers: decoyHeaders,
          body: {
            defaultOpeningFloat: newFloat,
            cashVarianceTolerance: Number(snpShiftBefore[1]),
            cashOutApprovalLimit: Number(snpShiftBefore[2]),
            blindClose: snpShiftBefore[3] === 't',
            dayAutoCloseDelayMinutes: Number(snpShiftBefore[4]),
          },
        },
      );
      assert.equal(rShift.status, 200, rShift.text);
      assert.equal(Number(readShiftSettingsRow(ID.outletA)[0]), newFloat);
      assert.deepEqual(
        readShiftSettingsRow(ID.outletAKmg),
        kmgShiftBefore,
        'shift KMG tak boleh tersentuh',
      );
      assert.equal(auditCount('shift.settings.update', ID.outletA), shiftAuditsSnpBefore + 1);
      assert.equal(auditCount('shift.settings.update', ID.outletAKmg), shiftAuditsKmgBefore);
    } finally {
      q(`update iam.outlet set receipt_footer = ${lit(origFooter)} where id = ${lit(ID.outletA)}`);
      q(
        `update shift.outlet_shift_settings
            set default_opening_float = ${Number(snpShiftBefore[0])}
          where outlet_id = ${lit(ID.outletA)}`,
      );
    }
  });

  test('klaim ekstra `oid` pada JWT backoffice bertanda tangan sah tetap diabaikan (hanya path)', async (t) => {
    if (needDb(t)) return;
    const mgrSnp = await createBoActor(
      ID.tenantA,
      'QA JwtOid',
      [['manager', ID.outletA]],
      'iam010-oid',
    );
    const now = Math.floor(Date.now() / 1000);
    const jwtWithOid = signTestJwt(
      {
        kind: 'backoffice',
        sub: mgrSnp.userId,
        tid: ID.tenantA,
        aid: mgrSnp.acc.id,
        oid: ID.outletA, // klaim ekstra mencoba menyuntik outlet SNP
      },
      { iat: now, exp: now + 900 },
    );
    if (!jwtWithOid) return t.skip('E2E_AUTH_JWT_KEYS kosong');

    // SNP tetap 200; KMG tetap 403 (klaim `oid: SNP` tidak mengalihkan otorisasi dari path KMG).
    const ok = await call('GET', `/outlets/${ID.outletA}/profile`, {
      auth: `Bearer ${jwtWithOid}`,
    });
    assert.equal(ok.status, 200, ok.text);
    assertApiError(
      await call('GET', `/outlets/${ID.outletAKmg}/profile`, { auth: `Bearer ${jwtWithOid}` }),
      403,
      'FORBIDDEN',
    );
  });
});

// =================================================================================================
// 3. Pencabutan izin instan tanpa menunggu token habis (token SAMA, tanpa login ulang)
// =================================================================================================

describe('CORE_IAM-010 · pencabutan izin berlaku instan tanpa cache', () => {
  test('cabut izin peran & hapus penugasan outlet langsung memblokir accessToken yang sama (+ balapan lock)', async (t) => {
    if (needDb(t)) return;
    const roleCode = `qa_rev_${randomBytes(3).toString('hex')}`;
    createRole(ID.tenantA, roleCode, [
      'iam.outlet.settings.view',
      'iam.outlet.manage',
      'shift.settings.manage',
    ]);
    const actor = await createBoActor(
      ID.tenantA,
      'QA Revoke',
      [[roleCode, ID.outletA]],
      'iam010-rev',
    );
    const snpProfBefore = readOutletProfileRow(ID.outletA);
    const snpShiftBefore = readShiftSettingsRow(ID.outletA);

    // 1. Awal: semua diizinkan dengan satu token yang sama.
    const r0 = await call('GET', `/outlets/${ID.outletA}/profile`, { auth: actor.auth });
    assert.equal(r0.status, 200, r0.text);
    assert.equal(r0.json.canEdit, true);
    const s0 = await call('GET', `/outlets/${ID.outletA}/shift-settings`, { auth: actor.auth });
    assert.equal(s0.status, 200, s0.text);
    assert.equal(s0.json.canEdit, true);

    // 2. Cabut iam.outlet.manage: PATCH langsung 403, GET tetap 200 tapi canEdit=false (token SAMA!).
    setRolePermission(ID.tenantA, roleCode, 'iam.outlet.manage', false);
    assertApiError(
      await call('PATCH', `/outlets/${ID.outletA}/profile`, {
        auth: actor.auth,
        body: { name: snpProfBefore[0] },
      }),
      403,
      'FORBIDDEN',
    );
    const r1 = await call('GET', `/outlets/${ID.outletA}/profile`, { auth: actor.auth });
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r1.json.canEdit, false);

    // 3. Cabut shift.settings.manage: PUT langsung 403, GET shift-settings canEdit=false.
    setRolePermission(ID.tenantA, roleCode, 'shift.settings.manage', false);
    assertApiError(
      await call('PUT', `/outlets/${ID.outletA}/shift-settings`, {
        auth: actor.auth,
        body: {
          defaultOpeningFloat: Number(snpShiftBefore[0]),
          cashVarianceTolerance: Number(snpShiftBefore[1]),
          cashOutApprovalLimit: Number(snpShiftBefore[2]),
          blindClose: snpShiftBefore[3] === 't',
          dayAutoCloseDelayMinutes: Number(snpShiftBefore[4]),
        },
      }),
      403,
      'FORBIDDEN',
    );
    const s1 = await call('GET', `/outlets/${ID.outletA}/shift-settings`, { auth: actor.auth });
    assert.equal(s1.status, 200, s1.text);
    assert.equal(s1.json.canEdit, false);

    // 4. Balapan deterministik: tahan lock pada iam.role_permission sambil menghapus izin (belum commit), kirim
    //    GET /profile hingga request API tertahan di DB, lalu commit → request yang menunggu langsung mendapat 403!
    const lock = await holdLock(
      `lock table iam.role_permission in access exclusive mode;
       delete from iam.role_permission p using iam.role r
        where r.id = p.role_id and r.tenant_id = ${lit(ID.tenantA)}
          and r.code = ${lit(roleCode)} and p.permission = 'iam.outlet.settings.view'`,
    );
    let inflight;
    try {
      inflight = call('GET', `/outlets/${ID.outletA}/profile`, { auth: actor.auth });
      await waitAppBlocked(1, 4000);
    } finally {
      await lock.release();
    }
    assertApiError(await inflight, 403, 'FORBIDDEN');

    // Request berikutnya (token SAMA) tetap 403 di kedua endpoint + /bo/me tidak lagi memuat izin tersebut.
    assertApiError(
      await call('GET', `/outlets/${ID.outletA}/shift-settings`, { auth: actor.auth }),
      403,
      'FORBIDDEN',
    );
    const me1 = await boMe(actor.session.accessToken);
    assert.equal(me1.status, 200, me1.text);
    const snpEntry = me1.json.outlets.find((o) => o.id === ID.outletA);
    assert.ok(snpEntry && !snpEntry.permissions.includes('iam.outlet.settings.view'));

    // 5. Kembalikan izin (→ 200 lagi dengan token SAMA), lalu hapus penugasan user_outlet_role → langsung 403!
    setRolePermission(ID.tenantA, roleCode, 'iam.outlet.settings.view', true);
    const rRestored = await call('GET', `/outlets/${ID.outletA}/profile`, { auth: actor.auth });
    assert.equal(rRestored.status, 200, rRestored.text);

    q(`delete from iam.user_outlet_role where user_id = ${lit(actor.userId)}`);
    assertApiError(
      await call('GET', `/outlets/${ID.outletA}/profile`, { auth: actor.auth }),
      403,
      'FORBIDDEN',
    );
    const me2 = await boMe(actor.session.accessToken);
    assert.equal(me2.status, 200, me2.text);
    assert.deepEqual(me2.json.outlets, []);
  });
});

// =================================================================================================
// 4. Isolasi lintas scope (`tenant` vs `outlet` vs `any_outlet`) & urutan `@RequiresModule`
// =================================================================================================

describe('CORE_IAM-010 · isolasi lintas cakupan & urutan @RequiresModule (probe app nyata)', () => {
  test('scope tenant tidak bisa diturunkan dari penugasan per-outlet (walau semua outlet) atau override kasir', async (t) => {
    if (needAppDb(t) || needDist(t)) return;
    const { app, tokens } = await getProbeApp();

    const signBo = async (tenantId, userId) =>
      `Bearer ${await tokens.signBackofficeAccess({ sub: userId, tid: tenantId, aid: uuidv7() })}`;

    // 1. User memegang peran Owner di SETIAP outlet tenant A secara terpisah (SNP + KMG), TANPA outlet_id IS NULL.
    const allIndividualOutlets = createUser(ID.tenantA, 'QA AllIndividual');
    createdUsers.push(allIndividualOutlets);
    assignRole(ID.tenantA, allIndividualOutlets, 'owner', ID.outletA);
    assignRole(ID.tenantA, allIndividualOutlets, 'owner', ID.outletAKmg);

    // 2. Owner semua outlet (NULL) yang dipersempit menjadi Kasir di KMG.
    const narrowedOwner = createUser(ID.tenantA, 'QA NarrowTenant');
    createdUsers.push(narrowedOwner);
    assignRole(ID.tenantA, narrowedOwner, 'owner', null);
    assignRole(ID.tenantA, narrowedOwner, 'kasir', ID.outletAKmg);

    // 3. Tenant-wide murni lewat peran kustom agar pencabutan bisa diuji pada scope tenant.
    const tenantRole = `qa_ten_${randomBytes(3).toString('hex')}`;
    createRole(ID.tenantA, tenantRole, ['iam.outlet.settings.view']);
    const pureTenant = createUser(ID.tenantA, 'QA PureTenant');
    createdUsers.push(pureTenant);
    assignRole(ID.tenantA, pureTenant, tenantRole, null);

    // Penugasan semua outlet secara terpisah (tanpa NULL) → DITOLAK 403 di scope tenant!
    assertApiError(
      await probeInject(app, 'GET', '/sec-iam010-probe/tenant-only', {
        auth: await signBo(ID.tenantA, allIndividualOutlets),
      }),
      403,
      'FORBIDDEN',
    );
    // Tetapi tetap diizinkan di scope outlet (SNP & KMG).
    assert.equal(
      (
        await probeInject(app, 'GET', `/outlets/${ID.outletA}/profile`, {
          auth: await signBo(ID.tenantA, allIndividualOutlets),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await probeInject(app, 'GET', `/outlets/${ID.outletAKmg}/profile`, {
          auth: await signBo(ID.tenantA, allIndividualOutlets),
        })
      ).status,
      200,
    );

    // Owner NULL dipersempit jadi Kasir di KMG → DITOLAK 403 di scope tenant!
    assertApiError(
      await probeInject(app, 'GET', '/sec-iam010-probe/tenant-only', {
        auth: await signBo(ID.tenantA, narrowedOwner),
      }),
      403,
      'FORBIDDEN',
    );

    // Tenant-wide murni → 200; cabut izin dari peran → request berikutnya token SAMA langsung 403!
    const pureToken = await signBo(ID.tenantA, pureTenant);
    assert.equal(
      (await probeInject(app, 'GET', '/sec-iam010-probe/tenant-only', { auth: pureToken })).status,
      200,
    );
    setRolePermission(ID.tenantA, tenantRole, 'iam.outlet.settings.view', false);
    assertApiError(
      await probeInject(app, 'GET', '/sec-iam010-probe/tenant-only', { auth: pureToken }),
      403,
      'FORBIDDEN',
    );
  });

  test('any_outlet: menolak izin tersebar lintas outlet maupun NULL+spesifik; penyempitan permittedOutlets menolak KMG', async (t) => {
    if (needAppDb(t) || needDist(t)) return;
    const { app, tokens } = await getProbeApp();
    const signBo = async (tenantId, userId) =>
      `Bearer ${await tokens.signBackofficeAccess({ sub: userId, tid: tenantId, aid: uuidv7() })}`;

    const roleUnlockOnly = `qa_unlk_${randomBytes(3).toString('hex')}`;
    const roleOrderOnly = `qa_ord_${randomBytes(3).toString('hex')}`;
    createRole(ID.tenantA, roleUnlockOnly, ['iam.pin.unlock']);
    createRole(ID.tenantA, roleOrderOnly, ['pos.order.create']);

    // 1. Tersebar di 2 outlet: pos.order.create di SNP + iam.pin.unlock di KMG → 403!
    const scattered = createUser(ID.tenantA, 'QA Scattered');
    createdUsers.push(scattered);
    assignRole(ID.tenantA, scattered, roleOrderOnly, ID.outletA);
    assignRole(ID.tenantA, scattered, roleUnlockOnly, ID.outletAKmg);
    assertApiError(
      await probeInject(app, 'GET', '/sec-iam010-probe/any-outlet-scattered', {
        auth: await signBo(ID.tenantA, scattered),
      }),
      403,
      'FORBIDDEN',
    );

    // 2. Tersebar antara NULL (iam.pin.unlock) dan override SNP (pos.order.create): tidak boleh digabung → 403!
    const splitNull = createUser(ID.tenantA, 'QA SplitNull');
    createdUsers.push(splitNull);
    assignRole(ID.tenantA, splitNull, roleUnlockOnly, null);
    assignRole(ID.tenantA, splitNull, roleOrderOnly, ID.outletA);
    assertApiError(
      await probeInject(app, 'GET', '/sec-iam010-probe/any-outlet-scattered', {
        auth: await signBo(ID.tenantA, splitNull),
      }),
      403,
      'FORBIDDEN',
    );

    // 3. Manager SNP memegang kedua izin di outlet yang SAMA (SNP) → 200; penyempitan permittedOutlets tolak KMG & outlet tenant B.
    const mgrSnp = createUser(ID.tenantA, 'QA MgrAny');
    createdUsers.push(mgrSnp);
    assignRole(ID.tenantA, mgrSnp, 'manager', ID.outletA);
    const mgrTok = await signBo(ID.tenantA, mgrSnp);
    assert.equal(
      (await probeInject(app, 'GET', '/sec-iam010-probe/any-outlet-scattered', { auth: mgrTok }))
        .status,
      200,
    );
    const okNarrow = await probeInject(app, 'POST', '/sec-iam010-probe/any-outlet-narrowed', {
      auth: mgrTok,
      body: { outletId: ID.outletA },
    });
    assert.equal(okNarrow.status, 200, okNarrow.text);
    assert.deepEqual(okNarrow.json.permitted, [ID.outletA]);
    for (const forbiddenTarget of [ID.outletAKmg, ID.outletB, uuidv7()]) {
      assertApiError(
        await probeInject(app, 'POST', '/sec-iam010-probe/any-outlet-narrowed', {
          auth: mgrTok,
          body: { outletId: forbiddenTarget },
        }),
        403,
        'FORBIDDEN',
      );
    }
  });

  test('@RequiresModule pada backoffice: lintas tenant → 404 (tak bocor modul), nonaktif → 403 MODULE_INACTIVE sebelum izin, nonaktif instan', async (t) => {
    if (needAppDb(t) || needDist(t)) return;
    const { app, tokens } = await getProbeApp();
    const signBo = async (tenantId, userId) =>
      `Bearer ${await tokens.signBackofficeAccess({ sub: userId, tid: tenantId, aid: uuidv7() })}`;

    const ownerA = await signBo(ID.tenantA, ID.rina);
    const kasirSnp = createUser(ID.tenantA, 'QA KsrMod');
    createdUsers.push(kasirSnp);
    assignRole(ID.tenantA, kasirSnp, 'kasir', ID.outletA);
    const kasirTok = await signBo(ID.tenantA, kasirSnp);

    // Simpan status awal MOD_KDS (SNP A, KMG A, B_SNP B) lalu set SNP A & B_SNP B aktif, KMG A nonaktif.
    const setKds = (tenantId, outletId, enabled) =>
      q(
        `insert into platform.outlet_module (id, tenant_id, outlet_id, module, enabled)
         values (${lit(uuidv7())}, ${lit(tenantId)}, ${lit(outletId)}, 'MOD_KDS', ${String(enabled)})
         on conflict (tenant_id, outlet_id, module) do update set enabled = excluded.enabled`,
      );
    const prevRows = q(
      `select tenant_id, outlet_id, enabled from platform.outlet_module where module = 'MOD_KDS'`,
    );
    try {
      setKds(ID.tenantA, ID.outletA, true);
      setKds(ID.tenantA, ID.outletAKmg, false);
      setKds(ID.tenantB, ID.outletB, true);

      // Outlet tenant B (meski MOD_KDS aktif di B) → 404 NOT_FOUND identik dengan UUID acak!
      const rCross = await probeInject(app, 'PUT', `/sec-iam010-probe/outlets/${ID.outletB}/kds`, {
        auth: ownerA,
      });
      const rRand = await probeInject(app, 'PUT', `/sec-iam010-probe/outlets/${uuidv7()}/kds`, {
        auth: ownerA,
      });
      assertApiError(rCross, 404, 'NOT_FOUND');
      assertApiError(rRand, 404, 'NOT_FOUND');
      assert.equal(rCross.text, rRand.text);

      // KMG A (MOD_KDS nonaktif): baik Owner maupun Kasir tanpa izin → 403 MODULE_INACTIVE (dicek sebelum izin).
      assertApiError(
        await probeInject(app, 'PUT', `/sec-iam010-probe/outlets/${ID.outletAKmg}/kds`, {
          auth: ownerA,
        }),
        403,
        'MODULE_INACTIVE',
      );
      assertApiError(
        await probeInject(app, 'PUT', `/sec-iam010-probe/outlets/${ID.outletAKmg}/kds`, {
          auth: kasirTok,
        }),
        403,
        'MODULE_INACTIVE',
      );

      // SNP A (MOD_KDS aktif): Owner → 200; Kasir (tanpa izin) → 403 FORBIDDEN.
      const rOk = await probeInject(app, 'PUT', `/sec-iam010-probe/outlets/${ID.outletA}/kds`, {
        auth: ownerA,
      });
      assert.equal(rOk.status, 200, rOk.text);
      assert.deepEqual(rOk.json, { outletId: ID.outletA });
      assertApiError(
        await probeInject(app, 'PUT', `/sec-iam010-probe/outlets/${ID.outletA}/kds`, {
          auth: kasirTok,
        }),
        403,
        'FORBIDDEN',
      );

      // Matikan MOD_KDS di SNP A → request berikutnya (tanpa cache) langsung 403 MODULE_INACTIVE.
      setKds(ID.tenantA, ID.outletA, false);
      assertApiError(
        await probeInject(app, 'PUT', `/sec-iam010-probe/outlets/${ID.outletA}/kds`, {
          auth: ownerA,
        }),
        403,
        'MODULE_INACTIVE',
      );
    } finally {
      q(`delete from platform.outlet_module where module = 'MOD_KDS'`);
      for (const [tid, oid, en] of prevRows) setKds(tid, oid, en === 't');
    }
  });
});

// =================================================================================================
// 5. Pemindai rute fail-closed + runtime fail-closed untuk route backoffice tanpa cakupan
// =================================================================================================

describe('CORE_IAM-010 · pemindai rute fail-closed & penolakan runtime', () => {
  test('pemindai metadata: seluruh route appModule lolos, 0 @Public()+@RequiresPermission, pelanggaran baru ditolak', async (t) => {
    if (needDist(t)) return;
    const req = createRequire(API_PKG);
    req('reflect-metadata');
    const { Controller, Get, Module } = req('@nestjs/common');
    const { appModule } = await import(new URL('./app.module.js', DIST_API));
    const { AuthSchemes, PUBLIC_ROUTE, PermissionScope, RequiresPermission } = await import(
      new URL('./platform/auth/index.js', DIST_API)
    );
    const { collectControllers, collectRoutes, routePermissionViolations } = await import(
      new URL('./platform/auth/route-metadata.js', DIST_API)
    );
    const { RequiresModule } = await import(new URL('./platform/modules/index.js', DIST_API));

    // 1. Seluruh route produksi di appModule lolos tanpa pelanggaran & mencakup route backoffice nyata.
    const prodControllers = collectControllers(appModule({}));
    const prodRoutes = collectRoutes(prodControllers);
    assert.deepEqual(routePermissionViolations(prodRoutes), []);
    const names = new Set(prodRoutes.map((r) => r.name));
    for (const expected of [
      'OutletProfileController#get',
      'OutletProfileController#patch',
      'ShiftSettingsController#get',
      'ShiftSettingsController#put',
      'BackofficeAuthController#me',
    ]) {
      assert.ok(names.has(expected), `route produksi ${expected} wajib terdeteksi pemindai`);
    }

    // 2. Pastikan tidak ada route @Public() di appModule yang juga memakai @RequiresPermission/@PermissionScope.
    for (const ctrl of prodControllers) {
      const classPub = Reflect.getMetadata(PUBLIC_ROUTE, ctrl) === true;
      for (const key of Object.getOwnPropertyNames(ctrl.prototype)) {
        if (key === 'constructor' || typeof ctrl.prototype[key] !== 'function') continue;
        const fn = ctrl.prototype[key];
        const isPub = Reflect.getMetadata(PUBLIC_ROUTE, fn) === true || classPub;
        if (!isPub) continue;
        const matched = prodRoutes.filter((r) => r.name === `${ctrl.name}#${key}`);
        for (const r of matched) {
          assert.equal(
            r.permissions.length,
            0,
            `@Public() ${r.name} tidak boleh ber-@RequiresPermission`,
          );
          assert.equal(r.scope, undefined, `@Public() ${r.name} tidak boleh ber-@PermissionScope`);
        }
      }
    }

    // 3. Route baru melanggar aturan (method-level, class-level, multi-path, DynamicModule bertingkat) → semua tertangkap.
    const P = 'iam.outlet.settings.view';
    const dec = (cls, m, list) => {
      const d = Object.getOwnPropertyDescriptor(cls.prototype, m);
      for (const fn of list) fn(cls.prototype, m, d);
    };

    class BadMethodCtrl {
      noScope() {
        return true;
      }
      scopeOnly() {
        return true;
      }
      paramMissing() {
        return true;
      }
      multiPathPartial() {
        return true;
      }
      emptyOutletParam() {
        return true;
      }
      invalidScope() {
        return true;
      }
      scopeOnPin() {
        return true;
      }
      moduleTenant() {
        return true;
      }
      moduleNoScope() {
        return true;
      }
    }
    Controller('bad-m')(BadMethodCtrl);
    dec(BadMethodCtrl, 'noScope', [Get('a'), AuthSchemes('backoffice'), RequiresPermission(P)]);
    dec(BadMethodCtrl, 'scopeOnly', [
      Get('b'),
      AuthSchemes('backoffice'),
      PermissionScope({ scope: 'tenant' }),
    ]);
    dec(BadMethodCtrl, 'paramMissing', [
      Get('outlets/:id/c'),
      AuthSchemes('backoffice'),
      RequiresPermission(P),
      PermissionScope({ scope: 'outlet', outletParam: 'outletId' }),
    ]);
    dec(BadMethodCtrl, 'multiPathPartial', [
      Get(['outlets/:outletId/ok', 'outlets/no-param']),
      AuthSchemes('backoffice'),
      RequiresPermission(P),
      PermissionScope({ scope: 'outlet', outletParam: 'outletId' }),
    ]);
    dec(BadMethodCtrl, 'emptyOutletParam', [
      Get('outlets/:outletId/e'),
      AuthSchemes('backoffice'),
      RequiresPermission(P),
      PermissionScope({ scope: 'outlet', outletParam: '' }),
    ]);
    dec(BadMethodCtrl, 'invalidScope', [
      Get('f'),
      AuthSchemes('backoffice'),
      RequiresPermission(P),
      PermissionScope({ scope: 'global' }),
    ]);
    dec(BadMethodCtrl, 'scopeOnPin', [
      Get('g'),
      RequiresPermission(P),
      PermissionScope({ scope: 'tenant' }),
    ]);
    dec(BadMethodCtrl, 'moduleTenant', [
      Get('h'),
      AuthSchemes('backoffice'),
      RequiresPermission(P),
      PermissionScope({ scope: 'tenant' }),
      RequiresModule('MOD_KDS'),
    ]);
    dec(BadMethodCtrl, 'moduleNoScope', [
      Get('i'),
      AuthSchemes('backoffice'),
      RequiresModule('MOD_KDS'),
    ]);

    class BadClassCtrl {
      unscopedFromClass() {
        return true;
      }
    }
    Controller('bad-c')(BadClassCtrl);
    AuthSchemes('backoffice')(BadClassCtrl);
    RequiresPermission(P)(BadClassCtrl);
    dec(BadClassCtrl, 'unscopedFromClass', [Get('x')]);

    class NestedMod {
      tag = 'nested';
    }
    Module({ controllers: [BadMethodCtrl, BadClassCtrl] })(NestedMod);
    class RootMod {
      tag = 'root';
    }
    Module({})(RootMod);
    class MidMod {
      tag = 'mid';
    }

    const dynamicRoot = { module: RootMod, imports: [{ module: MidMod, imports: [NestedMod] }] };
    const found = routePermissionViolations(collectRoutes(collectControllers(dynamicRoot)));
    const of = (name) => found.filter((v) => v.startsWith(`${name} `));

    assert.ok(of('BadMethodCtrl#noScope').some((s) => s.includes('tanpa @PermissionScope')));
    assert.ok(of('BadMethodCtrl#scopeOnly').some((s) => s.includes('tanpa @RequiresPermission')));
    assert.ok(
      of('BadMethodCtrl#paramMissing').some((s) => s.includes(':outletId tidak ada di path')),
    );
    assert.ok(
      of('BadMethodCtrl#multiPathPartial').some((s) => s.includes(':outletId tidak ada di path')),
    );
    assert.ok(of('BadMethodCtrl#emptyOutletParam').some((s) => s.includes('tidak sah')));
    assert.ok(of('BadMethodCtrl#invalidScope').some((s) => s.includes('tidak sah')));
    assert.ok(of('BadMethodCtrl#scopeOnPin').some((s) => s.includes('non-backoffice')));
    assert.ok(of('BadMethodCtrl#moduleTenant').some((s) => s.includes('tanpa cakupan outlet')));
    assert.ok(of('BadMethodCtrl#moduleNoScope').some((s) => s.includes('tanpa cakupan outlet')));
    assert.ok(
      of('BadClassCtrl#unscopedFromClass').some((s) => s.includes('tanpa @PermissionScope')),
    );
  });

  test('runtime fail-closed: route backoffice tanpa cakupan / salah konfigurasi / warisan kelas → 403 walau Owner', async (t) => {
    if (needAppDb(t) || needDist(t)) return;
    const { app, tokens } = await getProbeApp();
    const ownerA = `Bearer ${await tokens.signBackofficeAccess({
      sub: ID.rina,
      tid: ID.tenantA,
      aid: uuidv7(),
    })}`;

    const badPaths = [
      ['GET', '/sec-iam010-probe/no-scope'],
      ['GET', '/sec-iam010-probe/scope-only'],
      ['GET', `/sec-iam010-probe/outlets/${ID.outletA}/wrong-param`],
      ['GET', '/sec-iam010-probe/module-tenant'],
      ['POST', '/sec-iam010-probe/refresh-perm'],
      // Warisan kelas induk tanpa @PermissionScope: meski luput dari pemindai statis (QA-I010-01), runtime wajib 403.
      ['GET', '/sec-iam010-inherited/inherited-no-scope'],
    ];
    for (const [method, path] of badPaths) {
      assertApiError(await probeInject(app, method, path, { auth: ownerA }), 403, 'FORBIDDEN');
    }
  });
});

// =================================================================================================
// 6. RLS langsung (role `app` NOBYPASSRLS) & jejak log `authz.denied` tanpa kebocoran token
// =================================================================================================

describe('CORE_IAM-010 · RLS role app & log authz.denied tanpa kebocoran', () => {
  test('role app (NOBYPASSRLS): tanpa tenant / UUID nol → 0 baris; tenant A tidak melihat baris tenant B', (t) => {
    if (needAppDb(t)) return;
    const tables = [
      'iam.outlet',
      'iam.user_outlet_role',
      'iam.role_permission',
      'platform.outlet_module',
    ];
    for (const tbl of tables) {
      assert.equal(Number(q1(`select count(*) from ${tbl}`, APP_DB)), 0, `${tbl} tanpa tenant`);
      // psql -At mencetak baris hasil set_config lalu count(*) → ambil baris terakhir.
      const zeroRows = q(
        `begin;
           select set_config('app.tenant_id', ${lit(ZERO_UUID)}, true);
           select count(*) from ${tbl};
         commit;`,
        APP_DB,
      );
      assert.equal(Number(zeroRows.at(-1)?.[0]), 0, `${tbl} dengan UUID nol`);

      const crossRows = q(
        `begin;
           select set_config('app.tenant_id', ${lit(ID.tenantA)}, true);
           select count(*) from ${tbl} where tenant_id = ${lit(ID.tenantB)};
         commit;`,
        APP_DB,
      );
      assert.equal(Number(crossRows.at(-1)?.[0]), 0, `${tbl} tidak boleh melihat tenant B`);
    }
  });

  test('log API mencatat authz.denied pada 403, tanpa authz.denied lintas tenant & tanpa kebocoran token', async (t) => {
    if (needDb(t)) return;
    const logPath = process.env.E2E_API_LOG;
    if (!logPath || !existsSync(logPath)) return t.skip('E2E_API_LOG kosong atau tidak ditemukan');

    const mgrSnp = await createBoActor(
      ID.tenantA,
      'QA LogChk',
      [['manager', ID.outletA]],
      'iam010-log',
    );
    const beforeLen = readFileSync(logPath, 'utf8').length;

    // 1. Trigger 403 (KMG) → wajib muncul `authz.denied` untuk user + outlet KMG.
    assertApiError(
      await call('GET', `/outlets/${ID.outletAKmg}/profile`, { auth: mgrSnp.auth }),
      403,
      'FORBIDDEN',
    );
    // 2. Trigger 404 lintas tenant (B_SNP) → tidak boleh muncul `authz.denied` menyebut outlet B_SNP.
    assertApiError(
      await call('GET', `/outlets/${ID.outletB}/profile`, { auth: mgrSnp.auth }),
      404,
      'NOT_FOUND',
    );

    const delta = readFileSync(logPath, 'utf8').slice(beforeLen);
    assert.match(
      delta,
      new RegExp(
        `authz\\.denied user=${mgrSnp.userId} perm=iam\\.outlet\\.settings\\.view outlet=${ID.outletAKmg} route=GET `,
      ),
    );
    assert.ok(
      !delta.includes(`outlet=${ID.outletB}`),
      '404 lintas tenant tidak boleh dicatat sebagai authz.denied',
    );
    assert.ok(!delta.includes(mgrSnp.session.accessToken), 'accessToken bocor di log API');
    assert.ok(!delta.includes(mgrSnp.session.refreshToken), 'refreshToken bocor di log API');

    const leakCount = Number(
      q1(
        `select count(*) from platform.audit_log
          where before::text like ${lit(`%${mgrSnp.session.accessToken.slice(0, 24)}%`)}
             or after::text like ${lit(`%${mgrSnp.session.accessToken.slice(0, 24)}%`)}`,
      ),
    );
    assert.equal(leakCount, 0, 'token tidak boleh bocor ke audit_log');
  });
});
