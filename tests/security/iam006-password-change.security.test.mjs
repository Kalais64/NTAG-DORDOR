// CORE_IAM-006 · uji keamanan ganti kata sandi (mode wajib & mode sukarela, kebijakan sandi, pencabutan sesi,
// audit & kebocoran rahasia, allowlist skema auth `anonymous`) terhadap API BERJALAN + bukti DB role `app`
// (NOBYPASSRLS) + probe `appModule` nyata.
// Cakupan:
//   1. Mode wajib (`forced`): hanya akun `must_change_password` dengan tiket sah & belum kedaluwarsa; replay,
//      rantai tiket 422 (expires_at asal tidak diperpanjang), balapan paralel, tukar akun, pemalsuan JWT,
//      isolasi tanpa konteks tenant (HTTP strict & pagar `sys_fn` role `app`).
//   2. Mode sukarela (`voluntary`): wajib sandi lama, brute force dibatasi (lockout berurutan & paralel),
//      lintas skema token & user/akun nonaktif, kebijakan sandi (daftar umum, pola, identitas, `same_as_current`,
//      setelan `auth.password_min_length`, NFC vs NFKC), serta `[QA-I006-01]` bypass panjang lewat `U+0130`.
//   3. Pasca ganti: semua family refresh token lain di tenant sesi langsung dicabut (`revoked`), sesi tenant lain
//      mati pada refresh berikutnya, sesi user lain tidak terimbas, balapan refresh & ganti paralel aman;
//      audit `account.password_change` (tenant & RLS) + 0 kebocoran sandi/hash/email/tiket di DB & log API.
//   4. Allowlist skema auth `anonymous` & `@Public()` pada `appModule` + runtime fail-closed 403 berizin +
//      anti-enumerasi respons galat byte-identik.
//
// Env: `./lib/e1-client.mjs` + `./lib/pg-admin.mjs` (`E2E_DB_URL`, `E2E_APP_DB_URL`, `E2E_PSQL`)
//      Opsional: `E2E_AUTH_JWT_KEYS`, `E2E_API_LOG`. Tanpa literal rahasia/JWT — semua fixture dibangun runtime.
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
  jwtParts,
  setupApiProbe,
  uuidv7,
} from './lib/e1-client.mjs';
import {
  LOGIN_FAILED,
  ZERO_UUID,
  accountRow,
  boFamilyStatuses,
  boLogin,
  boRefresh,
  boSession,
  boSessionRow,
  bumpTokenVersion,
  createAccount,
  createTenant,
  createUser,
  passwordLockedAudits,
  randomPassword,
  selectTenant,
  setAccountPassword,
  setPlatformSetting,
  signTestJwt,
} from './lib/bo-fixture.mjs';
import { APP_DB, DB, lit, q, q1, qErr } from './lib/pg-admin.mjs';

setupApiProbe(['kota', 'sinar']);

const DIST_API = new URL('../../apps/api/dist/', import.meta.url);
const API_PKG = new URL('../../apps/api/package.json', import.meta.url);

const FORCED_401 = {
  code: 'UNAUTHENTICATED',
  message: 'Tiket atau sesi tidak sah atau kedaluwarsa',
};
const SESSION_401 = { code: 'UNAUTHENTICATED', message: 'Sesi tidak sah atau kedaluwarsa' };

/** Kumpulan rahasia uji (sandi, tiket, token, email) untuk pemindaian kebocoran di akhir suite. */
const sensitiveValues = new Set();
const createdAccounts = [];
const createdTenants = [];
const createdUsers = [];

const trackSecret = (...vals) => {
  for (const v of vals) {
    if (typeof v === 'string' && v.length >= 8) sensitiveValues.add(v);
  }
};

const trackResponse = (r) => {
  trackSecret(r.json?.accessToken, r.json?.refreshToken, r.json?.details?.changeTicket);
  if (Array.isArray(r.json?.tenants)) {
    for (const item of r.json.tenants) trackSecret(item?.loginTicket);
  }
  return r;
};

/** Frasa sandi kuat runtime (≥24 kar, bebas kata konteks/pola/daftar umum). */
const freshPhrase = (len = 24) => {
  const pw = `Kopi-${randomBytes(Math.ceil(len)).toString('base64url')}`.slice(0, len);
  trackSecret(pw);
  return pw;
};

const changePw = async (body, auth, headers = {}) => {
  trackSecret(body?.currentPassword, body?.newPassword, body?.changeTicket);
  return trackResponse(await call('POST', '/auth/password/change', { auth, body, headers }));
};

const loginTracked = async (email, password) => {
  trackSecret(email, password);
  return trackResponse(await boLogin(email, password));
};

const selectTracked = async (loginTicket) => trackResponse(await selectTenant(loginTicket));
const refreshTracked = async (refreshToken) => trackResponse(await boRefresh(refreshToken));

const makeAccount = async (members, opts = {}) => {
  const acc = await createAccount(members, opts);
  createdAccounts.push(acc.id);
  trackSecret(acc.email, acc.password);
  return acc;
};

const makeTenant = (status = 'active') => {
  const t = createTenant(status);
  createdTenants.push(t.tenantId);
  return t;
};

const makeUser = (tenantId, name) => {
  const u = createUser(tenantId, name);
  createdUsers.push(u);
  return u;
};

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

const needDist = (t) => {
  if (!existsSync(new URL('./app.module.js', DIST_API))) {
    t.skip('apps/api/dist belum dibuild (jalankan build @seduhin/api)');
    return true;
  }
  return false;
};

const needJwtKeys = (t) => {
  if (process.env.E2E_AUTH_JWT_KEYS?.split(',')[0]?.trim()) return false;
  t.skip('E2E_AUTH_JWT_KEYS kosong (kunci API uji lokal)');
  return true;
};

const mustSign = (claims, opts) => {
  const tok = signTestJwt(claims, opts);
  assert.ok(tok, 'signTestJwt gagal walau E2E_AUTH_JWT_KEYS terisi');
  trackSecret(tok);
  return tok;
};

const assertSecHeaders = (r) => {
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(
    r.headers.get('content-security-policy'),
    "default-src 'none'; frame-ancestors 'none'",
  );
  assert.equal(r.headers.get('x-powered-by'), null);
};

const accountState = (id) => {
  const row = q(
    `select password_hash, must_change_password, token_version, failed_login_count, status,
            coalesce(password_changed_at::text, '')
       from platform.account where id = ${lit(id)}`,
  )[0];
  return row
    ? {
        hash: row[0],
        must: row[1] === 't',
        ver: Number(row[2]),
        failed: Number(row[3]),
        status: row[4],
        changedAt: row[5],
      }
    : undefined;
};

const grantExpiresAt = (jti) =>
  q1(`select expires_at::text from platform.account_login_grant where id = ${lit(jti)}`);

const changeAudits = (accountId) =>
  q(
    `select tenant_id, coalesce(actor_user_id::text, ''), coalesce(actor_label, ''), result::text,
            entity_type, after::text
       from platform.audit_log
      where action = 'account.password_change' and entity_id = ${lit(accountId)}
      order by id`,
  ).map(([tenantId, actorUserId, actorLabel, result, entityType, afterJson]) => ({
    tenantId,
    actorUserId,
    actorLabel,
    result,
    entityType,
    after: JSON.parse(afterJson),
  }));

/** Jalankan SQL sebagai role `app` (NOBYPASSRLS) dalam satu transaksi lokal (opsional konteks tenant). */
const appSql = (sqlText, { tenantId, userId } = {}) => {
  const sets = [
    tenantId ? `perform set_config('app.tenant_id', ${lit(tenantId)}, true);` : '',
    userId ? `perform set_config('app.user_id', ${lit(userId)}, true);` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const prefix = sets ? `do $$ begin ${sets} end $$;` : '';
  return q(`begin;\n${prefix}\n${sqlText}\ncommit;`, APP_DB);
};

let probeApp;
async function getProbeApp() {
  if (probeApp) return probeApp;
  const apiReq = createRequire(API_PKG);
  apiReq('reflect-metadata');
  const { Controller, Get, Module } = apiReq('@nestjs/common');
  const { appModule } = await import(new URL('./app.module.js', DIST_API));
  const { loadApiConfig } = await import(new URL('./platform/config/api-config.js', DIST_API));
  const { createApp } = await import(new URL('./platform/http/create-app.js', DIST_API));
  const { AuthSchemes, CurrentAuth, CurrentBackoffice, RequiresPermission, TokenService } =
    await import(new URL('./platform/auth/index.js', DIST_API));

  const dec = (cls, m, list) => {
    const d = Object.getOwnPropertyDescriptor(cls.prototype, m);
    for (const fn of list) fn(cls.prototype, m, d);
  };

  class AnonSecProbeController {
    only(a, b) {
      return { hasPrincipal: a !== undefined || b !== undefined };
    }
    permAnon() {
      return { leaked: true };
    }
    permBackofficeAnon() {
      return { leaked: true };
    }
  }
  Controller('sec-iam006-anon')(AnonSecProbeController);
  CurrentAuth(true)(AnonSecProbeController.prototype, 'only', 0);
  CurrentBackoffice(true)(AnonSecProbeController.prototype, 'only', 1);
  dec(AnonSecProbeController, 'only', [Get('only'), AuthSchemes('anonymous')]);
  dec(AnonSecProbeController, 'permAnon', [
    Get('perm-anon'),
    AuthSchemes('anonymous'),
    RequiresPermission('iam.pin.unlock'),
  ]);
  dec(AnonSecProbeController, 'permBackofficeAnon', [
    Get('perm-bo-anon'),
    AuthSchemes('backoffice', 'anonymous'),
    RequiresPermission('iam.pin.unlock'),
  ]);

  class AnonSecProbeModule {
    readonly = true;
  }
  Module({ controllers: [AnonSecProbeController] })(AnonSecProbeModule);

  const { privateKey } = generateKeyPairSync('ed25519');
  const jwtKey = `sec6:${privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')}`;
  const cfg = loadApiConfig({
    DATABASE_URL: APP_DB,
    AUTH_JWT_KEYS: jwtKey,
    LOGIN_LOG_HMAC_KEY: randomBytes(32).toString('base64'),
    OUTBOX_RELAY: 'off',
    OUTBOX_WORKER: 'off',
  });
  const app = await createApp(appModule(cfg, { extraImports: [AnonSecProbeModule] }), {
    corsOrigins: [],
    logger: false,
  });
  probeApp = { app, tokens: app.get(TokenService) };
  return probeApp;
}

after(async () => {
  if (probeApp) {
    await probeApp.app.close();
    probeApp = undefined;
  }
  if (!DB) return;
  // Pulihkan setelan & bersihkan fixture runtime agar suite idempoten bila dijalankan ulang.
  try {
    setPlatformSetting('auth.password_min_length', 15);
    setPlatformSetting('auth.password_max_attempts', 10);
    for (const id of createdAccounts) {
      q(`delete from iam.auth_session where account_id = ${lit(id)}`);
      q(`delete from platform.account_login_grant where account_id = ${lit(id)}`);
      q(`delete from platform.user_tenant_membership where account_id = ${lit(id)}`);
      q(`delete from platform.account where id = ${lit(id)}`);
    }
    for (const u of createdUsers) {
      q(`delete from iam.auth_session where user_id = ${lit(u)}`);
      q(`delete from iam.user_outlet_role where user_id = ${lit(u)}`);
      q(`delete from iam."user" where id = ${lit(u)}`);
    }
    for (const tid of createdTenants) {
      q(`delete from iam.auth_session where tenant_id = ${lit(tid)}`);
      q(`delete from iam."user" where tenant_id = ${lit(tid)}`);
      q(`delete from platform.tenant where id = ${lit(tid)}`);
    }
  } catch {
    // Jangan tutupi hasil test bila DB sudah berhenti saat teardown.
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// 1. MODE WAJIB (`forced`)
// ═══════════════════════════════════════════════════════════════════════════════

describe('1. Mode wajib (forced): rantai tiket, replay, tukar akun, kedaluwarsa, isolasi', () => {
  test('Rantai tiket 422 tidak memperpanjang expires_at, replay ditolak, balapan 5x paralel tepat 1x 200, multi-tenant -> select_tenant', async (t) => {
    if (dbGuard(t)) return;
    const tA = makeTenant('active');
    const acc = await makeAccount([[tA.tenantId, tA.userId]], { must: true, tag: 'fchain' });

    // Login wajib ganti sandi → 403 + changeTicket T1.
    const rLogin = await loginTracked(acc.email, acc.password);
    assertApiError(rLogin, 403, 'PASSWORD_CHANGE_REQUIRED');
    const t1 = rLogin.json.details?.changeTicket;
    assert.equal(typeof t1, 'string');
    const jti1 = jwtParts(t1)[1].jti;
    const exp1 = grantExpiresAt(jti1);
    assert.ok(exp1, 'grant T1 wajib tercatat di DB');

    // 422 kebijakan → dapat tiket pengganti T2 dengan expires_at identik T1; T1 langsung hangus.
    const rShort = await changePw({
      changeTicket: t1,
      currentPassword: acc.password,
      newPassword: 'terlalupendek',
    });
    assertApiError(rShort, 422, 'PASSWORD_POLICY');
    assertSecHeaders(rShort);
    assert.ok(rShort.json.details?.reasons?.includes('too_short'));
    const t2 = rShort.json.details?.changeTicket;
    assert.equal(typeof t2, 'string');
    assert.notEqual(t2, t1);
    const jti2 = jwtParts(t2)[1].jti;
    assert.equal(grantExpiresAt(jti2), exp1, 'rantai tiket tidak boleh memperpanjang expires_at');

    // Replay T1 → 401 identik.
    const rReplay1 = await changePw({
      changeTicket: t1,
      currentPassword: acc.password,
      newPassword: freshPhrase(),
    });
    assert.equal(rReplay1.status, 401);
    assert.deepEqual(rReplay1.json, FORCED_401);
    assertSecHeaders(rReplay1);

    // Backdate expires_at grant T2 melewati now() (walau JWT exp masih valid) → 401.
    q(
      `update platform.account_login_grant set expires_at = now() - interval '2 seconds' where id = ${lit(jti2)}`,
    );
    const rExpired = await changePw({
      changeTicket: t2,
      currentPassword: acc.password,
      newPassword: freshPhrase(),
    });
    assert.equal(rExpired.status, 401);
    assert.deepEqual(rExpired.json, FORCED_401);

    // Login ulang → T3 → balapan 5x paralel ganti sandi dengan T3 yang sama → tepat 1x 200, 4x 401.
    const rLogin2 = await loginTracked(acc.email, acc.password);
    assertApiError(rLogin2, 403, 'PASSWORD_CHANGE_REQUIRED');
    const t3 = rLogin2.json.details.changeTicket;
    const phrases = Array.from({ length: 5 }, () => freshPhrase());
    const race = await Promise.all(
      phrases.map((pw) =>
        changePw({ changeTicket: t3, currentPassword: acc.password, newPassword: pw }),
      ),
    );
    const winners = race.filter((r) => r.status === 200);
    const losers = race.filter((r) => r.status === 401);
    assert.equal(winners.length, 1, `harapan 1 pemenang, dapat ${String(winners.length)}`);
    assert.equal(losers.length, 4, `harapan 4 kalah, dapat ${String(losers.length)}`);
    for (const l of losers) assert.deepEqual(l.json, FORCED_401);
    const winRes = winners[0];
    assertSecHeaders(winRes);
    assert.equal(winRes.json.next, 'session');

    // Pasca sukses: must_change_password=false, token_version=2, replay T3 -> 401, sandi lama -> 401, sandi pemenang -> 200.
    const st = accountState(acc.id);
    assert.equal(st.must, false);
    assert.equal(st.ver, 2);
    assert.ok(st.changedAt !== '', 'password_changed_at wajib terisi');
    const rReplay3 = await changePw({
      changeTicket: t3,
      currentPassword: acc.password,
      newPassword: freshPhrase(),
    });
    assert.equal(rReplay3.status, 401);
    assert.deepEqual(rReplay3.json, FORCED_401);
    assert.deepEqual((await loginTracked(acc.email, acc.password)).json, LOGIN_FAILED);
    const winIdx = race.indexOf(winRes);
    const rNewLogin = await loginTracked(acc.email, phrases[winIdx]);
    assert.equal(rNewLogin.status, 200, rNewLogin.text);
    assert.equal(rNewLogin.json.next, 'session');

    // Multi-tenant must_change_password → 200 select_tenant dengan tiket versi baru, sekali pakai.
    const tB = makeTenant('active');
    const multi = await makeAccount(
      [
        [tA.tenantId, makeUser(tA.tenantId, 'QA MultiA')],
        [tB.tenantId, makeUser(tB.tenantId, 'QA MultiB')],
      ],
      { must: true, tag: 'fmulti' },
    );
    const mLogin = await loginTracked(multi.email, multi.password);
    assertApiError(mLogin, 403, 'PASSWORD_CHANGE_REQUIRED');
    const mNew = freshPhrase();
    const mChange = await changePw({
      changeTicket: mLogin.json.details.changeTicket,
      currentPassword: multi.password,
      newPassword: mNew,
    });
    assert.equal(mChange.status, 200, mChange.text);
    assert.equal(mChange.json.next, 'select_tenant');
    assert.equal(mChange.json.tenants.length, 2);
    const [firstBrand, secondBrand] = mChange.json.tenants;
    assert.equal(jwtParts(firstBrand.loginTicket)[1].tokenVersion, 2);
    assert.equal((await selectTracked(firstBrand.loginTicket)).status, 200);
    assert.equal((await selectTracked(secondBrand.loginTicket)).status, 401);
  });

  test('Pemalsuan tiket, jenis tiket silang, tukar akun, bukan must_change_password, akun disabled, & versi usang ditolak seragam', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const tA = makeTenant('active');
    const tB = makeTenant('active');
    const accX = await makeAccount([[tA.tenantId, tA.userId]], { must: true, tag: 'swapx' });
    const accY = await makeAccount([[tB.tenantId, tB.userId]], { must: true, tag: 'swapy' });
    const accNormalMulti = await makeAccount(
      [
        [tA.tenantId, makeUser(tA.tenantId, 'QA NormA')],
        [tB.tenantId, makeUser(tB.tenantId, 'QA NormB')],
      ],
      { must: false, tag: 'normm' },
    );

    const beforeY = accountState(accY.id);
    const beforeNorm = accountState(accNormalMulti.id);

    // 1. select_tenant loginTicket (punya tid, must=false) sebagai changeTicket → 401 & grant tidak terpakai.
    const rMulti = await loginTracked(accNormalMulti.email, accNormalMulti.password);
    assert.equal(rMulti.status, 200);
    assert.equal(rMulti.json.next, 'select_tenant');
    const selectTicket = rMulti.json.tenants[0].loginTicket;
    const rWrongKind = await changePw({
      changeTicket: selectTicket,
      currentPassword: accNormalMulti.password,
      newPassword: freshPhrase(),
    });
    assert.equal(rWrongKind.status, 401);
    assert.deepEqual(rWrongKind.json, FORCED_401);
    assert.deepEqual(accountState(accNormalMulti.id), beforeNorm);
    // Grant select_tenant tetap sah dipakai di endpoint aslinya.
    const rSel = await selectTracked(selectTicket);
    assert.equal(rSel.status, 200, 'loginTicket tidak boleh hangus saat ditolak /password/change');

    // 2. changeTicket (tanpa tid) ke /auth/select-tenant → 401 & changeTicket tetap sah.
    const rLogX = await loginTracked(accX.email, accX.password);
    assertApiError(rLogX, 403, 'PASSWORD_CHANGE_REQUIRED');
    const ticketX = rLogX.json.details.changeTicket;
    const rCrossSel = await selectTracked(ticketX);
    assert.equal(rCrossSel.status, 401);

    // 3. Token jenis lain (backoffice access/refresh, POS access, device), alg:none, & kunci penyerang → 401.
    const posAuth = await bearer(T.kota, ID.sari, PIN.sari);
    const posTok = posAuth.replace(/^Bearer /, '');
    const now = Math.floor(Date.now() / 1000);
    const algNone = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({
      typ: 'login_ticket',
      aid: accX.id,
      tokenVersion: 1,
      jti: jwtParts(ticketX)[1].jti,
      iat: now,
      exp: now + 300,
    })}.`;
    const attacker = generateKeyPairSync('ed25519');
    const badInput = `${b64url({ alg: 'EdDSA', kid: 'k1' })}.${b64url({
      typ: 'login_ticket',
      aid: accX.id,
      tokenVersion: 1,
      jti: jwtParts(ticketX)[1].jti,
      iat: now,
      exp: now + 300,
    })}`;
    const attackerJwt = `${badInput}.${sign(null, Buffer.from(badInput), attacker.privateKey).toString('base64url')}`;

    for (const fake of [
      rSel.json.accessToken,
      rSel.json.refreshToken,
      posTok,
      T.kota,
      algNone,
      attackerJwt,
    ]) {
      const r = await changePw({
        changeTicket: fake,
        currentPassword: accX.password,
        newPassword: freshPhrase(),
      });
      assert.equal(r.status, 401, `token palsu harus 401: ${r.text}`);
      assert.deepEqual(r.json, FORCED_401);
    }

    // 4. Subtest butuh kunci JWT API: tukar aid↔jti, exp JWT lewat, akun must=false bertiket, versi usang, disabled.
    await t.test(
      'JWT tertandatangani kunci API: tukar akun, exp lewat, must=false, versi usang, akun disabled',
      async (st) => {
        if (needJwtKeys(st)) return;
        const claimsX = jwtParts(ticketX)[1];

        // 4a. Tukar akun: jti milik X tetapi aid milik Y → 401; Y & X tidak berubah.
        const swapped = mustSign(
          { typ: 'login_ticket', aid: accY.id, tokenVersion: 1, jti: claimsX.jti },
          { exp: now + 300 },
        );
        const rSwap = await changePw({
          changeTicket: swapped,
          currentPassword: accY.password,
          newPassword: freshPhrase(),
        });
        assert.equal(rSwap.status, 401);
        assert.deepEqual(rSwap.json, FORCED_401);
        assert.deepEqual(accountState(accY.id), beforeY);

        // 4b. JWT exp di masa lalu (walau grant DB masih valid) → 401.
        const jwtExp = mustSign(
          { typ: 'login_ticket', aid: accX.id, tokenVersion: 1, jti: claimsX.jti },
          { iat: now - 400, exp: now - 10 },
        );
        const rJwtExp = await changePw({
          changeTicket: jwtExp,
          currentPassword: accX.password,
          newPassword: freshPhrase(),
        });
        assert.equal(rJwtExp.status, 401);
        assert.deepEqual(rJwtExp.json, FORCED_401);

        // 4c. Akun must_change_password=false dengan grant ticket sah + JWT tanpa tid → 401 (diblokir DB), hash tetap!
        const nonMust = await makeAccount([[tA.tenantId, makeUser(tA.tenantId, 'QA NonMust')]], {
          must: false,
          tag: 'nonmust',
        });
        const beforeNonMust = accountState(nonMust.id);
        const forgedJti = uuidv7();
        q(
          `insert into platform.account_login_grant (id, kind, account_id, expires_at)
         values (${lit(forgedJti)}, 'ticket', ${lit(nonMust.id)}, now() + interval '5 minutes')`,
        );
        const nonMustJwt = mustSign(
          { typ: 'login_ticket', aid: nonMust.id, tokenVersion: 1, jti: forgedJti },
          { exp: now + 300 },
        );
        const rNonMust = await changePw({
          changeTicket: nonMustJwt,
          currentPassword: nonMust.password,
          newPassword: freshPhrase(),
        });
        assert.equal(
          rNonMust.status,
          401,
          'akun tanpa must_change_password tidak boleh ganti via mode wajib',
        );
        assert.deepEqual(rNonMust.json, FORCED_401);
        assert.deepEqual(accountState(nonMust.id), beforeNonMust);

        // 4d. Akun tidak ada (UUID acak) bertanda tangan sah → 401 byte-identik (anti-enumerasi).
        const ghostJwt = mustSign(
          { typ: 'login_ticket', aid: uuidv7(), tokenVersion: 1, jti: uuidv7() },
          { exp: now + 300 },
        );
        const rGhost = await changePw({
          changeTicket: ghostJwt,
          currentPassword: randomPassword(),
          newPassword: freshPhrase(),
        });
        assert.equal(rGhost.status, 401);
        assert.deepEqual(rGhost.json, FORCED_401);
        assert.equal(rGhost.text, rSwap.text);
        assert.equal(rGhost.text, rNonMust.text);
      },
    );

    // 5. token_version naik sebelum changeTicket dipakai → 401.
    const rLogY = await loginTracked(accY.email, accY.password);
    assertApiError(rLogY, 403, 'PASSWORD_CHANGE_REQUIRED');
    bumpTokenVersion(accY.id);
    const rStale = await changePw({
      changeTicket: rLogY.json.details.changeTicket,
      currentPassword: accY.password,
      newPassword: freshPhrase(),
    });
    assert.equal(rStale.status, 401);
    assert.deepEqual(rStale.json, FORCED_401);

    // 6. Akun dinonaktifkan sesudah tiket terbit → 401.
    q(`update platform.account set status = 'disabled' where id = ${lit(accX.id)}`);
    const rDis = await changePw({
      changeTicket: ticketX,
      currentPassword: accX.password,
      newPassword: freshPhrase(),
    });
    assert.equal(rDis.status, 401);
    assert.deepEqual(rDis.json, FORCED_401);
    assert.equal(rDis.text, rStale.text);
  });

  test('Isolasi tanpa konteks tenant: body ekstra 400, header decoy diabaikan, & pagar DB role app (NOBYPASSRLS)', async (t) => {
    if (appDbGuard(t)) return;
    const tA = makeTenant('active');
    const tB = makeTenant('active');
    const accA = await makeAccount([[tA.tenantId, tA.userId]], { must: true, tag: 'isoa' });
    const accB = await makeAccount([[tB.tenantId, tB.userId]], { must: false, tag: 'isob' });
    const beforeB = accountState(accB.id);

    const rLogin = await loginTracked(accA.email, accA.password);
    assertApiError(rLogin, 403, 'PASSWORD_CHANGE_REQUIRED');
    const ticketA = rLogin.json.details.changeTicket;

    // Body dengan field asing (accountId / tenantId / tenant_id / outletId / userId) → 400 VALIDATION; tiket tak hangus.
    for (const [k, v] of [
      ['accountId', accB.id],
      ['tenantId', tB.tenantId],
      ['tenant_id', tB.tenantId],
      ['outletId', ID.outletB],
      ['userId', tB.userId],
    ]) {
      const r = await changePw({
        changeTicket: ticketA,
        currentPassword: accA.password,
        newPassword: freshPhrase(),
        [k]: v,
      });
      assertApiError(r, 400, 'VALIDATION');
    }

    // Header decoy x-tenant-id / x-outlet-id diabaikan; hanya accA yang berubah, accB utuh.
    const rOk = await changePw(
      { changeTicket: ticketA, currentPassword: accA.password, newPassword: freshPhrase() },
      undefined,
      { 'x-tenant-id': tB.tenantId, 'x-outlet-id': ID.outletB },
    );
    assert.equal(rOk.status, 200, rOk.text);
    assert.equal(accountState(accA.id).ver, 2);
    assert.deepEqual(accountState(accB.id), beforeB);

    // Pagar DB langsung role `app` (NOBYPASSRLS):
    const roleFlags = q(`select rolsuper, rolbypassrls from pg_roles where rolname = 'app'`)[0];
    assert.deepEqual(roleFlags, ['f', 'f'], 'role app wajib non-superuser dan NOBYPASSRLS');

    for (const sqlText of [
      'select count(*) from platform.account',
      'select count(*) from platform.account_login_grant',
      `update platform.account set must_change_password = false where id = ${lit(accB.id)}`,
      `update platform.platform_setting set value = '15'::jsonb where key = 'auth.password_min_length'`,
    ]) {
      const err = qErr(sqlText, APP_DB);
      assert.ok(
        err && /permission denied/i.test(err),
        `app harus ditolak (${sqlText}): ${String(err)}`,
      );
    }

    // Tanpa konteks tenant: account_change_password pada akun must_change_password=false → STALE, tanpa mutasi.
    const fakeArgon = `$argon2id$v=19$m=19456,t=2,p=1$${randomBytes(8).toString('hex')}$${randomBytes(8).toString('hex')}`;
    const staleForced = JSON.parse(
      appSql(
        `select platform.account_change_password(${lit(accB.id)}::uuid, 1, ${lit(fakeArgon)});`,
      )[0][0],
    );
    assert.deepEqual(staleForced, { ok: false, code: 'STALE' });
    assert.deepEqual(accountState(accB.id), beforeB);

    // Dalam konteks tenant A dengan user A mencoba mengubah akun B → STALE, tanpa mutasi.
    const staleCrossTenant = JSON.parse(
      appSql(
        `select platform.account_change_password(${lit(accB.id)}::uuid, 1, ${lit(fakeArgon)});`,
        { tenantId: tA.tenantId, userId: tA.userId },
      )[0][0],
    );
    assert.deepEqual(staleCrossTenant, { ok: false, code: 'STALE' });
    assert.deepEqual(accountState(accB.id), beforeB);

    // Dalam konteks tenant B tetapi user salah (user lain) → STALE, tanpa mutasi.
    const otherUserB = makeUser(tB.tenantId, 'QA OtherB');
    const staleWrongUser = JSON.parse(
      appSql(
        `select platform.account_change_password(${lit(accB.id)}::uuid, 1, ${lit(fakeArgon)});`,
        { tenantId: tB.tenantId, userId: otherUserB },
      )[0][0],
    );
    assert.deepEqual(staleWrongUser, { ok: false, code: 'STALE' });
    assert.deepEqual(accountState(accB.id), beforeB);

    // Hash bukan argon2id → SQLSTATE 22023.
    const badHashErr = qErr(
      `select platform.account_change_password(${lit(accB.id)}::uuid, 1, 'plain-text-not-hash')`,
      APP_DB,
    );
    assert.ok(
      badHashErr && /argon2id/i.test(badHashErr),
      `hash non-argon2id harus ditolak: ${String(badHashErr)}`,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 2. MODE SUKARELA (`voluntary`) & KEBIJAKAN KATA SANDI
// ═══════════════════════════════════════════════════════════════════════════════

describe('2. Mode sukarela (voluntary): sandi lama, brute force, kebijakan, setelan, & Unicode', () => {
  test('Wajib sandi lama, brute force dibatasi (berurutan + paralel), lintas skema & user/akun nonaktif ditolak', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const tA = makeTenant('active');
    const acc = await makeAccount([[tA.tenantId, tA.userId]], { must: false, tag: 'volbf' });
    const sess = await boSession(acc);
    trackSecret(sess.accessToken, sess.refreshToken);
    const auth = `Bearer ${sess.accessToken}`;

    // Tanpa Authorization & tanpa changeTicket → 401.
    const rAnon = await changePw({ currentPassword: acc.password, newPassword: freshPhrase() });
    assert.equal(rAnon.status, 401);
    assert.deepEqual(rAnon.json, FORCED_401);

    // Bearer sah + changeTicket palsu/milik orang lain → 401 tanpa mengubah akun pemilik Bearer.
    const beforeCombo = accountState(acc.id);
    const fakeTicket = `${b64url({ alg: 'EdDSA', kid: 'k1' })}.${b64url({ typ: 'login_ticket', aid: uuidv7(), tokenVersion: 1, jti: uuidv7() })}.invalid`;
    const rCombo = await changePw(
      { changeTicket: fakeTicket, currentPassword: acc.password, newPassword: freshPhrase() },
      auth,
    );
    assert.equal(rCombo.status, 401);
    assert.deepEqual(rCombo.json, FORCED_401);
    assert.deepEqual(accountState(acc.id), beforeCombo);

    // currentPassword kosong / hilang → 400 VALIDATION.
    assertApiError(
      await changePw({ currentPassword: '', newPassword: freshPhrase() }, auth),
      400,
      'VALIDATION',
    );
    assertApiError(await changePw({ newPassword: freshPhrase() }, auth), 400, 'VALIDATION');

    // Lintas skema token & header rusak → 401 (tidak pernah jatuh ke anonymous).
    const posAuth = await bearer(T.kota, ID.sari, PIN.sari);
    const mustAcc = await makeAccount([[tA.tenantId, makeUser(tA.tenantId, 'QA MustHdr')]], {
      must: true,
      tag: 'musthdr',
    });
    const mustTicket = (await loginTracked(mustAcc.email, mustAcc.password)).json.details
      .changeTicket;
    for (const badAuth of [
      posAuth,
      `Device ${T.kota}`,
      `Bearer ${sess.refreshToken}`,
      `Bearer ${mustTicket}`,
      '',
      'Bearer',
      'Bearer x.y.z',
      `Basic ${Buffer.from('u:p').toString('base64')}`,
    ]) {
      const r = await changePw(
        { currentPassword: acc.password, newPassword: freshPhrase() },
        badAuth,
      );
      assert.equal(
        r.status,
        401,
        `header tidak sah harus 401 (${badAuth.slice(0, 12)}): ${r.text}`,
      );
    }

    // currentPassword salah (walau newPassword melanggar kebijakan) → 401 LOGIN_FAILED tanpa details, +1 gagal.
    const beforeBf = accountState(acc.id);
    const rBadCur = await changePw(
      { currentPassword: `${acc.password}-x`, newPassword: 'pendek' },
      auth,
    );
    assert.equal(rBadCur.status, 401);
    assert.deepEqual(rBadCur.json, LOGIN_FAILED);
    assert.equal('details' in rBadCur.json, false);
    assert.equal(accountState(acc.id).failed, beforeBf.failed + 1);

    // Brute force dibatasi: set batas 5, 4 percobaan salah lagi (total 5) → terkunci!
    setPlatformSetting('auth.password_max_attempts', 5);
    try {
      for (let i = 0; i < 4; i++) {
        const r = await changePw(
          { currentPassword: `${acc.password}-salah-${String(i)}`, newPassword: freshPhrase() },
          auth,
        );
        assert.equal(r.status, 401);
        assert.deepEqual(r.json, LOGIN_FAILED);
      }
      const lockedRow = accountRow(acc.id);
      assert.equal(Number(lockedRow[0]), 0, 'failed_login_count direset saat kunci aktif');
      assert.ok(lockedRow[1] !== '', 'login_locked_until wajib terisi');
      assert.equal(passwordLockedAudits(acc.id), 1);

      // Percobaan ke-6 dengan currentPassword BENAR saat terkunci → tetap 401 LOGIN_FAILED byte-identik!
      const rLocked = await changePw(
        { currentPassword: acc.password, newPassword: freshPhrase() },
        auth,
      );
      assert.equal(rLocked.status, 401);
      assert.deepEqual(rLocked.json, LOGIN_FAILED);
      assert.equal(
        rLocked.text,
        rBadCur.text,
        'akun terkunci tidak boleh dibedakan dari sandi salah',
      );
      assert.equal(accountState(acc.id).hash, beforeBf.hash);

      // Balapan 8x paralel currentPassword salah pada akun lain → terkunci dengan tepat 1 audit.
      const accPar = await makeAccount([[tA.tenantId, makeUser(tA.tenantId, 'QA ParBf')]], {
        must: false,
        tag: 'parbf',
      });
      const sessPar = await boSession(accPar);
      trackSecret(sessPar.accessToken, sessPar.refreshToken);
      const resPar = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          changePw(
            {
              currentPassword: `salah-${String(i)}-${randomPassword()}`,
              newPassword: freshPhrase(),
            },
            `Bearer ${sessPar.accessToken}`,
          ),
        ),
      );
      for (const r of resPar) {
        assert.equal(r.status, 401);
        assert.deepEqual(r.json, LOGIN_FAILED);
      }
      assert.equal(passwordLockedAudits(accPar.id), 1, 'lockout paralel wajib tepat 1 audit');
    } finally {
      setPlatformSetting('auth.password_max_attempts', 10);
    }

    // User iam.user dinonaktifkan mid-session → 401 UNAUTHENTICATED.
    const uDis = makeUser(tA.tenantId, 'QA UserDis');
    const accUDis = await makeAccount([[tA.tenantId, uDis]], { must: false, tag: 'udis' });
    const sUDis = await boSession(accUDis);
    trackSecret(sUDis.accessToken, sUDis.refreshToken);
    q(`update iam."user" set status = 'disabled' where id = ${lit(uDis)}`);
    const rUDis = await changePw(
      { currentPassword: accUDis.password, newPassword: freshPhrase() },
      `Bearer ${sUDis.accessToken}`,
    );
    assert.equal(rUDis.status, 401);
    assert.deepEqual(rUDis.json, SESSION_401);

    // Akun platform.account dinonaktifkan mid-session → 401 UNAUTHENTICATED.
    const accDis = await makeAccount([[tA.tenantId, makeUser(tA.tenantId, 'QA AccDis')]], {
      must: false,
      tag: 'adis',
    });
    const sAccDis = await boSession(accDis);
    trackSecret(sAccDis.accessToken, sAccDis.refreshToken);
    q(`update platform.account set status = 'disabled' where id = ${lit(accDis.id)}`);
    const rAccDis = await changePw(
      { currentPassword: accDis.password, newPassword: freshPhrase() },
      `Bearer ${sAccDis.accessToken}`,
    );
    assert.equal(rAccDis.status, 401);
    assert.deepEqual(rAccDis.json, FORCED_401);
  });

  test('Kebijakan sandi: daftar umum, pola, konteks identitas, sama dengan lama, setelan panjang, & NFC vs NFKC', async (t) => {
    if (dbGuard(t)) return;
    const tA = makeTenant('active');
    const acc = await makeAccount([[tA.tenantId, tA.userId]], { must: false, tag: 'policy' });
    const sess = await boSession(acc);
    trackSecret(sess.accessToken, sess.refreshToken);
    const auth = `Bearer ${sess.accessToken}`;

    // Endpoint publik GET /auth/password-policy.
    const rPol = await call('GET', '/auth/password-policy');
    assert.equal(rPol.status, 200, rPol.text);
    assert.deepEqual(rPol.json, { minLength: 15, maxLength: 128 });
    assertSecHeaders(rPol);

    // 1. Daftar sandi umum & pola berulang/keyboard (termasuk beda huruf besar/kecil) → 422 common (tanpa changeTicket).
    for (const commonPw of [
      'passwordpassword',
      'PASSWORDPASSWORD',
      '123456789012345',
      '543210987654321',
      'qwertyuiopasdfgh',
      '1q2w3e4r5t6y7u8i',
      'aaaaaaaaaaaaaaa',
    ]) {
      const r = await changePw({ currentPassword: acc.password, newPassword: commonPw }, auth);
      assertApiError(r, 422, 'PASSWORD_POLICY');
      assert.ok(r.json.details.reasons.includes('common'), `harus common (${commonPw}): ${r.text}`);
      assert.equal(
        r.json.details.changeTicket,
        undefined,
        'mode sukarela tidak boleh mengembalikan changeTicket',
      );
    }

    // 2. Kata konteks identitas (lokal email, nama brand, seduhin) → 422 contains_identity.
    const localPart = acc.email.split('@')[0];
    for (const idPw of [`${localPart}123456`, `${tA.name} 12345678`, 'seduhinseduhin1']) {
      const r = await changePw({ currentPassword: acc.password, newPassword: idPw }, auth);
      assertApiError(r, 422, 'PASSWORD_POLICY');
      assert.ok(
        r.json.details.reasons.includes('contains_identity'),
        `harus contains_identity (${idPw}): ${r.text}`,
      );
    }

    // 3. Sama dengan lama (persis, beda huruf, & ekuivalen NFC↔NFD) → 422 same_as_current.
    const nfcBase = `caf\u00e9-seduh-${randomBytes(8).toString('hex')}`;
    const nfdBase = `cafe\u0301-${nfcBase.slice(5)}`;
    trackSecret(nfcBase, nfdBase);
    await setAccountPassword(acc.id, nfcBase);
    for (const samePw of [nfcBase, nfcBase.toUpperCase(), nfdBase]) {
      const r = await changePw({ currentPassword: nfcBase, newPassword: samePw }, auth);
      assertApiError(r, 422, 'PASSWORD_POLICY');
      assert.ok(r.json.details.reasons.includes('same_as_current'), r.text);
    }

    // 4. Terlalu pendek (14 NFC code point, termasuk NFD 21 code unit = 14 NFC) → 422 too_short; 129 kar → 400.
    const nfd14 = `${'e\u0301'.repeat(7)}kopi123`;
    const rNfd14 = await changePw({ currentPassword: nfcBase, newPassword: nfd14 }, auth);
    assertApiError(rNfd14, 422, 'PASSWORD_POLICY');
    assert.ok(rNfd14.json.details.reasons.includes('too_short'));
    assertApiError(
      await changePw({ currentPassword: nfcBase, newPassword: `K${'x'.repeat(127)}z` }, auth),
      400,
      'VALIDATION',
    );

    // 5. Setelan non-default auth.password_min_length = 20 & nilai di luar rentang → fallback 15.
    try {
      setPlatformSetting('auth.password_min_length', 20);
      assert.deepEqual((await call('GET', '/auth/password-policy')).json, {
        minLength: 20,
        maxLength: 128,
      });
      const r19 = await changePw({ currentPassword: nfcBase, newPassword: freshPhrase(19) }, auth);
      assertApiError(r19, 422, 'PASSWORD_POLICY');
      assert.ok(r19.json.details.reasons.includes('too_short'));

      // Nilai di luar rentang (10, 65, string) → kembali default 15.
      for (const invalid of [10, 65, '20']) {
        setPlatformSetting('auth.password_min_length', invalid);
        assert.deepEqual((await call('GET', '/auth/password-policy')).json, {
          minLength: 15,
          maxLength: 128,
        });
      }

      // Frasa ≥20 karakter yang memuat nama brand di tengah kalimat (bukan hanya kata konteks) + NFC → 200!
      setPlatformSetting('auth.password_min_length', 20);
      const validNfc = `pagi ini ${tA.name} caf\u00e9 ramai ${randomBytes(4).toString('hex')}`;
      trackSecret(validNfc);
      const rOk = await changePw({ currentPassword: nfcBase, newPassword: validNfc }, auth);
      assert.equal(rOk.status, 200, rOk.text);

      // Login dengan bentuk NFD yang setara → 200; huruf lebar penuh (NFKC) → 401 LOGIN_FAILED.
      const validNfd = validNfc.normalize('NFD');
      assert.equal((await loginTracked(acc.email, validNfd)).status, 200);
      const fullwidth = validNfc.replace('pagi', '\uff50\uff41\uff47\uff49');
      assert.deepEqual((await loginTracked(acc.email, fullwidth)).json, LOGIN_FAILED);
    } finally {
      setPlatformSetting('auth.password_min_length', 15);
    }
  });

  test('[QA-I006-01] Bypass kebijakan panjang lewat ekspansi kapitalisasi Unicode (U+0130) harus ditolak too_short & batas 128 sah diterima', async (t) => {
    if (dbGuard(t)) return;
    const tA = makeTenant('active');
    const acc = await makeAccount([[tA.tenantId, tA.userId]], { must: false, tag: 'unicode' });
    const sess = await boSession(acc);
    trackSecret(sess.accessToken, sess.refreshToken);
    const auth = `Bearer ${sess.accessToken}`;

    // 8 code point NFC ('İ' × 7 + 'x'): passwordLength = 8 (< 15), tetapi toLowerCase() mengembang jadi 15 code point!
    const short8DotI = `${'\u0130'.repeat(7)}x`;
    const rShort = await changePw({ currentPassword: acc.password, newPassword: short8DotI }, auth);
    assert.equal(
      rShort.status,
      422,
      `[QA-I006-01] sandi 8 code point NFC (U+0130 x7 + 'x') melewati batas minimum 15: HTTP ${String(rShort.status)} ${String(rShort.json?.code ?? rShort.json?.next ?? '')}`,
    );
    assertApiError(rShort, 422, 'PASSWORD_POLICY');
    assert.ok(rShort.json.details.reasons.includes('too_short'));

    // Batas atas sah 128 code point NFC yang memuat 'İ': tidak boleh ditolak too_long.
    const valid128 = `\u0130${randomBytes(63).toString('hex')}z`; // 1 + 126 + 1 = 128 code point NFC
    assert.equal(Array.from(valid128.normalize('NFC')).length, 128);
    const rMax = await changePw({ currentPassword: acc.password, newPassword: valid128 }, auth);
    assert.equal(
      rMax.status,
      200,
      `[QA-I006-01] sandi sah 128 code point NFC yang memuat U+0130 ditolak: HTTP ${String(rMax.status)} ${String(rMax.json?.code ?? '')}`,
    );
  });

  test('[QA-I006-02] Mode wajib: currentPassword decoy + newPassword = sandi sementara ditolak 401 seragam tanpa tiket & tanpa menaikkan hitungan gagal', async (t) => {
    if (dbGuard(t)) return;
    const tA = makeTenant('active');
    const acc = await makeAccount([[tA.tenantId, tA.userId]], { must: true, tag: 'decoy' });
    const rLogin = await loginTracked(acc.email, acc.password);
    assertApiError(rLogin, 403, 'PASSWORD_CHANGE_REQUIRED');
    const ticket = rLogin.json.details.changeTicket;
    const before = accountState(acc.id);

    const rDecoy = await changePw({
      changeTicket: ticket,
      currentPassword: 'decoy-not-temp-password',
      newPassword: acc.password,
    });
    assert.equal(
      rDecoy.status,
      401,
      `[QA-I006-02] sandi sementara dipertahankan lewat currentPassword palsu: HTTP ${String(rDecoy.status)}`,
    );
    assert.deepEqual(rDecoy.json, FORCED_401);
    assert.deepEqual(
      accountState(acc.id),
      before,
      'akun (hash, must, versi, hitungan gagal) tidak berubah',
    );
    // Tiket asal hangus (tanpa pengganti): dipakai lagi dengan sandi benar → 401 byte-identik.
    const rReuse = await changePw({
      changeTicket: ticket,
      currentPassword: acc.password,
      newPassword: freshPhrase(),
    });
    assert.equal(rReuse.status, 401);
    assert.equal(rReuse.text, rDecoy.text);
    // Sandi sementara tetap wajib diganti.
    assertApiError(await loginTracked(acc.email, acc.password), 403, 'PASSWORD_CHANGE_REQUIRED');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3. PENCABUTAN SESI, BALAPAN PARALEL, AUDIT & KEBOCORAN RAHASIA
// ═══════════════════════════════════════════════════════════════════════════════

describe('3. Pencabutan semua family sesi, balapan paralel, audit RLS, & 0 kebocoran rahasia', () => {
  test('Ganti sandi mencabut seluruh family lain (aktif, terotasi, tenant lain), sesi user lain utuh, & balapan paralel aman', async (t) => {
    if (dbGuard(t)) return;
    const tA = makeTenant('active');
    const tB = makeTenant('active');
    const userA = tA.userId;
    const userB = tB.userId;
    const otherUserA = makeUser(tA.tenantId, 'QA OtherA');

    const acc = await makeAccount(
      [
        [tA.tenantId, userA],
        [tB.tenantId, userB],
      ],
      { must: false, tag: 'revoke' },
    );
    const accOther = await makeAccount([[tA.tenantId, otherUserA]], { must: false, tag: 'other' });

    const loginIn = async (account, tenantId, pw = account.password) => {
      const r = await loginTracked(account.email, pw);
      assert.equal(r.status, 200, r.text);
      if (r.json.next === 'session') return r.json;
      const ticket = r.json.tenants.find((x) => x.tenantId === tenantId)?.loginTicket;
      assert.ok(ticket, `brand ${tenantId} tidak ditemukan`);
      const sel = await selectTracked(ticket);
      assert.equal(sel.status, 200, sel.text);
      return sel.json;
    };

    const f1 = await loginIn(acc, tA.tenantId);
    const f2 = await loginIn(acc, tA.tenantId);
    const f3Init = await loginIn(acc, tA.tenantId);
    const f3Child = (await refreshTracked(f3Init.refreshToken)).json;
    const fB = await loginIn(acc, tB.tenantId);
    const fOther = await boSession(accOther);
    trackSecret(fOther.accessToken, fOther.refreshToken);

    const fam1 = boSessionRow(f1.refreshToken)[2];
    const fam2 = boSessionRow(f2.refreshToken)[2];
    const fam3 = boSessionRow(f3Child.refreshToken)[2];
    const famB = boSessionRow(fB.refreshToken)[2];

    const pw2 = freshPhrase();
    const rChg = await changePw(
      { currentPassword: acc.password, newPassword: pw2 },
      `Bearer ${f1.accessToken}`,
    );
    assert.equal(rChg.status, 200, rChg.text);
    assert.equal(rChg.json.next, 'session');
    const fNew = rChg.json;

    // F1, F2, F3 (termasuk child) langsung revoked & ditolak 401 saat refresh.
    for (const [label, tok, fam] of [
      ['F1', f1.refreshToken, fam1],
      ['F2', f2.refreshToken, fam2],
      ['F3-child', f3Child.refreshToken, fam3],
    ]) {
      assert.ok(
        boFamilyStatuses(fam).every((s) => s === 'revoked'),
        `semua baris ${label} wajib revoked`,
      );
      assert.equal((await refreshTracked(tok)).status, 401, `${label} tidak boleh bisa refresh`);
    }

    // Sesi di tenant B mati pada refresh berikutnya & seluruh family B revoked + audit auth.session_revoked.
    assert.equal((await refreshTracked(fB.refreshToken)).status, 401);
    assert.ok(
      boFamilyStatuses(famB).every((s) => s === 'revoked'),
      'family tenant B wajib revoked saat refresh sesudah ganti sandi',
    );
    const revAuditsB = Number(
      q1(
        `select count(*) from platform.audit_log
          where tenant_id = ${lit(tB.tenantId)} and action = 'auth.session_revoked' and entity_id = ${lit(userB)}`,
      ),
    );
    assert.ok(revAuditsB >= 1, 'pencabutan sesi tenant B wajib tercatat di audit');

    // Sesi user lain di tenant A tetap utuh & bisa refresh; sesi baru juga bisa refresh.
    assert.equal((await refreshTracked(fOther.refreshToken)).status, 200);
    const rNewRef = await refreshTracked(fNew.refreshToken);
    assert.equal(rNewRef.status, 200, rNewRef.text);

    // Balapan 1: ganti sandi sukarela bersamaan dengan refresh family F_race (tanpa deadlock/500, 0 sesi lama aktif).
    const fRace = await loginIn(acc, tA.tenantId, pw2);
    const fRace2 = await loginIn(acc, tA.tenantId, pw2);
    const pw3 = freshPhrase();
    const [chgRace, refRace] = await Promise.all([
      changePw({ currentPassword: pw2, newPassword: pw3 }, `Bearer ${rNewRef.json.accessToken}`),
      refreshTracked(fRace.refreshToken),
    ]);
    assert.equal(chgRace.status, 200, chgRace.text);
    assert.ok(
      [200, 401].includes(refRace.status),
      `refresh balapan tidak boleh 5xx: ${refRace.text}`,
    );
    // Sesi lama F_race2 & (bila menang sementara) hasil rotasi F_race tidak boleh bisa refresh lagi.
    assert.equal((await refreshTracked(fRace2.refreshToken)).status, 401);
    if (refRace.status === 200) {
      assert.equal((await refreshTracked(refRace.json.refreshToken)).status, 401);
    }
    const activeFamilies = q(
      `select distinct family_id from iam.auth_session
        where tenant_id = ${lit(tA.tenantId)} and user_id = ${lit(userA)}
          and kind = 'backoffice' and status <> 'revoked'`,
    ).map((r) => r[0]);
    const winnerFam = boSessionRow(chgRace.json.refreshToken)[2];
    assert.deepEqual(activeFamilies, [winnerFam], 'hanya sesi pemenang yang boleh masih aktif');

    // Balapan 2: 2x ganti sandi sukarela paralel → tepat 1x 200, 1x 401 UNAUTHENTICATED, tanpa 5xx/deadlock.
    const pw4a = freshPhrase();
    const pw4b = freshPhrase();
    const bearer3 = `Bearer ${chgRace.json.accessToken}`;
    const [pA, pB] = await Promise.all([
      changePw({ currentPassword: pw3, newPassword: pw4a }, bearer3),
      changePw({ currentPassword: pw3, newPassword: pw4b }, bearer3),
    ]);
    const statuses = [pA.status, pB.status].sort((a, b) => a - b);
    assert.deepEqual(
      statuses,
      [200, 401],
      `balapan 2x ganti sandi harus [200, 401]: ${pA.text} | ${pB.text}`,
    );
    const winP = pA.status === 200 ? pA : pB;
    assert.equal((await refreshTracked(winP.json.refreshToken)).status, 200);
  });

  test('Audit account.password_change (mode wajib UUID nol vs sukarela tenant, RLS, imutabilitas) & 0 kebocoran rahasia di DB/log', async (t) => {
    if (appDbGuard(t)) return;
    const tA = makeTenant('active');
    const tB = makeTenant('active');

    // Buat state sendiri (tahan dijalankan terpisah via --test-name-pattern).
    const accForced = await makeAccount([[tA.tenantId, tA.userId]], { must: true, tag: 'audf' });
    const forcedTicket = (await loginTracked(accForced.email, accForced.password)).json.details
      .changeTicket;
    const forcedNew = freshPhrase();
    assert.equal(
      (
        await changePw({
          changeTicket: forcedTicket,
          currentPassword: accForced.password,
          newPassword: forcedNew,
        })
      ).status,
      200,
    );

    const accVol = await makeAccount([[tA.tenantId, makeUser(tA.tenantId, 'QA AudVol')]], {
      must: false,
      tag: 'audv',
    });
    const volSess = await boSession(accVol);
    trackSecret(volSess.accessToken, volSess.refreshToken);
    const volNew = freshPhrase();
    assert.equal(
      (
        await changePw(
          { currentPassword: accVol.password, newPassword: volNew },
          `Bearer ${volSess.accessToken}`,
        )
      ).status,
      200,
    );

    // Cek baris audit mode wajib: UUID nol, tanpa aktor/label, mode=forced, tanpa sandi.
    const fAuds = changeAudits(accForced.id);
    assert.equal(fAuds.length, 1);
    assert.deepEqual(fAuds[0], {
      tenantId: ZERO_UUID,
      actorUserId: '',
      actorLabel: '',
      result: 'ok',
      entityType: 'account',
      after: { mode: 'forced', tokenVersion: 2 },
    });

    // Cek baris audit mode sukarela: tenant A, aktor = user sesi, mode=voluntary, tanpa sandi.
    const vAuds = changeAudits(accVol.id);
    assert.equal(vAuds.length, 1);
    assert.equal(vAuds[0].tenantId, tA.tenantId);
    assert.notEqual(vAuds[0].actorUserId, '');
    assert.equal(vAuds[0].actorLabel, '');
    assert.equal(vAuds[0].result, 'ok');
    assert.equal(vAuds[0].entityType, 'account');
    assert.deepEqual(vAuds[0].after, { mode: 'voluntary', tokenVersion: 2 });

    // RLS role `app`: audit UUID nol tidak terlihat dari tenant A maupun B; audit sukarela A tidak terlihat di B.
    const seenForcedA = Number(
      appSql(
        `select count(*) from platform.audit_log where action = 'account.password_change' and entity_id = ${lit(accForced.id)};`,
        { tenantId: tA.tenantId },
      )[0][0],
    );
    const seenVolA = Number(
      appSql(
        `select count(*) from platform.audit_log where action = 'account.password_change' and entity_id = ${lit(accVol.id)};`,
        { tenantId: tA.tenantId },
      )[0][0],
    );
    const seenVolB = Number(
      appSql(
        `select count(*) from platform.audit_log where action = 'account.password_change' and entity_id = ${lit(accVol.id)};`,
        { tenantId: tB.tenantId },
      )[0][0],
    );
    assert.equal(seenForcedA, 0, 'audit UUID nol tidak boleh terlihat tenant A');
    assert.equal(seenVolA, 1, 'audit sukarela A wajib terlihat tenant A');
    assert.equal(seenVolB, 0, 'audit sukarela A tidak boleh terlihat tenant B');

    // Role `app` dilarang menyisipkan audit sentinel UUID nol palsu maupun mengubah/menghapus audit_log.
    const insErr = qErr(
      `insert into platform.audit_log (id, tenant_id, action, result, entity_type, entity_id)
       values (${lit(uuidv7())}, ${lit(ZERO_UUID)}, 'account.password_change', 'ok', 'account', ${lit(accVol.id)})`,
      APP_DB,
    );
    assert.ok(insErr, 'app tidak boleh menyisipkan audit sentinel UUID nol langsung');
    const delErr = qErr(
      `delete from platform.audit_log where entity_id = ${lit(accVol.id)}`,
      APP_DB,
    );
    assert.ok(delErr && /permission denied/i.test(delErr), 'app tidak boleh menghapus audit_log');

    // Pemindaian kebocoran rahasia di seluruh audit_log & file log API (`E2E_API_LOG`).
    const auditDump = q(
      `select coalesce(entity_id, '') || ' ' || coalesce(before::text, '') || ' ' || coalesce(after::text, '')
         from platform.audit_log where action in ('account.password_change', 'auth.password_locked', 'auth.backoffice_login', 'auth.session_revoked')`,
    )
      .map((r) => r[0])
      .join('\n');
    assert.ok(!auditDump.includes('$argon2id$'), 'hash argon2id bocor di audit_log');
    for (const secret of sensitiveValues) {
      assert.ok(
        !auditDump.includes(secret),
        `rahasia/email uji bocor di audit_log (len=${String(secret.length)})`,
      );
    }

    await t.test('0 kebocoran sandi/hash/email/tiket/token di E2E_API_LOG', (st) => {
      const logPath = process.env.E2E_API_LOG;
      if (!logPath || !existsSync(logPath)) {
        st.skip('E2E_API_LOG kosong atau file tidak ada');
        return;
      }
      const logText = readFileSync(logPath, 'utf8');
      assert.ok(!logText.includes('$argon2id$'), 'hash argon2id bocor di log API');
      for (const secret of sensitiveValues) {
        assert.ok(
          !logText.includes(secret),
          `rahasia/email/tiket uji bocor di E2E_API_LOG (len=${String(secret.length)})`,
        );
      }
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 4. ALLOWLIST SKEMA `anonymous` & ANTI-ENUMERASI
// ═══════════════════════════════════════════════════════════════════════════════

describe('4. Skema auth anonymous allowlist & runtime fail-closed', () => {
  test('Skema anonymous hanya di rute allowlist (/auth/password/change) + runtime fail-closed 403 bila berizin', async (t) => {
    if (appDbGuard(t) || needDist(t)) return;
    const apiReq = createRequire(API_PKG);
    apiReq('reflect-metadata');
    const { appModule } = await import(new URL('./app.module.js', DIST_API));
    const { collectControllers, collectRoutes, routePermissionViolations } = await import(
      new URL('./platform/auth/route-metadata.js', DIST_API)
    );
    const { PUBLIC_ROUTE } = await import(new URL('./platform/auth/auth.decorators.js', DIST_API));

    const { privateKey } = generateKeyPairSync('ed25519');
    const mod = appModule({
      databaseUrl: APP_DB,
      apiHost: '127.0.0.1',
      apiPort: 0,
      corsOrigins: [],
      authJwtKeys: `scan:${privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')}`,
      loginLogHmacKey: randomBytes(32).toString('hex'),
      outboxRelay: false,
      outboxWorker: false,
    });
    const ctrls = collectControllers(mod);
    const routes = collectRoutes(ctrls);

    // 1. Pemindai rute produksi wajib 0 pelanggaran.
    assert.deepEqual(routePermissionViolations(routes), []);

    // 2. Allowlist ketat skema `anonymous` di seluruh appModule: HANYA POST /auth/password/change.
    const anonRoutes = routes
      .filter((r) => r.schemes.includes('anonymous'))
      .map((r) => `${r.name} (${r.path})`)
      .sort();
    assert.deepEqual(
      anonRoutes,
      ['PasswordChangeController#post (/auth/password/change)'],
      `rute berskema anonymous di luar allowlist terdeteksi: ${anonRoutes.join(', ')}`,
    );

    // 3. Allowlist ketat `@Public()` di seluruh appModule.
    const publicRoutes = [];
    for (const c of ctrls) {
      for (const k of Object.getOwnPropertyNames(c.prototype)) {
        if (k === 'constructor' || typeof c.prototype[k] !== 'function') continue;
        const isPub =
          Reflect.getMetadata(PUBLIC_ROUTE, c.prototype[k]) ?? Reflect.getMetadata(PUBLIC_ROUTE, c);
        if (isPub) publicRoutes.push(`${c.name}#${k}`);
      }
    }
    assert.deepEqual(
      publicRoutes.sort(),
      [
        'BackofficeAuthController#postLogin',
        'BackofficeAuthController#selectTenant',
        'HealthController#health',
        'PasswordChangeController#policy',
      ],
      `rute @Public() di luar allowlist: ${publicRoutes.join(', ')}`,
    );

    // 4. Probe runtime appModule nyata: anonymous tanpa header → tanpa principal; header buruk → 401; + izin → 403 fail-closed.
    const { app, tokens } = await getProbeApp();
    const fastify = app.getHttpAdapter().getInstance();
    const boOwner = `Bearer ${await tokens.signBackofficeAccess({
      sub: ID.rina,
      tid: ID.tenantA,
      aid: uuidv7(),
    })}`;
    const inj = async (path, auth) => {
      const res = await fastify.inject({
        method: 'GET',
        url: `/api/sec-iam006-anon/${path}`,
        headers: auth === undefined ? {} : { authorization: auth },
      });
      return { status: res.statusCode, json: res.json() };
    };

    assert.deepEqual(await inj('only'), { status: 200, json: { hasPrincipal: false } });
    assert.equal((await inj('only', 'Bearer x.y.z')).status, 401);
    assert.equal((await inj('only', boOwner)).status, 401);
    assert.equal((await inj('perm-anon')).status, 403);
    assert.equal((await inj('perm-anon', boOwner)).status, 403);
    assert.equal((await inj('perm-bo-anon')).status, 403);
    assert.equal((await inj('perm-bo-anon', boOwner)).status, 403);
  });
});
