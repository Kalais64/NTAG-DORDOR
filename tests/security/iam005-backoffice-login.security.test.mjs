// CORE_IAM-005 · uji keamanan login backoffice (akun global), pilih brand, kunci akun, dan sesi backoffice
// terhadap API BERJALAN (black-box) + bukti DB role `app` (NOBYPASSRLS).
// Cakupan:
//   1. Enumerasi akun (`LOGIN_FAILED` seragam + waktu respons dummy-hash + lockout paralel + log HMAC tanpa email/sandi)
//   2. Replay/reuse `loginTicket` & `changeTicket`, balapan paralel `select-tenant`, manipulasi JWT, pagar `sys_fn`
//   3. `select-tenant` ke brand bukan anggota / dicabut / `closed` / user `inactive` → 403 `NOT_A_MEMBER` (tiket hangus)
//   4. Isolasi lintas `kind`: token backoffice di endpoint POS dan token POS/perangkat di endpoint backoffice (akses + refresh/logout)
//   5. Refresh backoffice, rotasi/tenggang, balapan (`lockFamily` — logout/reuse/`token_version`/`disabled`), pencabutan
//   6. Isolasi tenant (`/bo/me`, multi-brand, RLS `iam.auth_session` & audit sentinel UUID nol, tanpa kebocoran rahasia)
//
// Env: `./lib/e1-client.mjs` + `./lib/pg-admin.mjs` (`E2E_DB_URL`, `E2E_APP_DB_URL`, `E2E_PSQL`)
//      Opsional: `E2E_AUTH_JWT_KEYS` (penandatanganan JWT uji untuk tiket/refresh kedaluwarsa & klaim palsu),
//      `E2E_API_LOG` (file log stdout/stderr API), `E2E_LOGIN_LOG_HMAC_KEY` (verifikasi HMAC log gagal login).
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';

import {
  ID,
  PIN,
  T,
  assertApiError,
  b64url,
  bearer,
  call,
  cartA,
  guard,
  jwtParts,
  order,
  pinLogin,
  setupApiProbe,
  uuidv7,
} from './lib/e1-client.mjs';
import {
  LOGIN_FAILED,
  ZERO_UUID,
  accountRow,
  boFamilyStatuses,
  boLogin,
  boLogout,
  boMe,
  boRefresh,
  boSession,
  boSessionRow,
  bumpTokenVersion,
  createAccount,
  createTenant,
  createUser,
  lockAccount,
  passwordLockedAudits,
  randomEmail,
  randomPassword,
  selectTenant,
  setAccountPassword,
  setPlatformSetting,
  signTestJwt,
} from './lib/bo-fixture.mjs';
import { APP_DB, DB, holdLock, lit, q, q1, qErr, sha256, waitAppBlocked } from './lib/pg-admin.mjs';

setupApiProbe(['kota', 'sinar']);

const GENERIC_401 = { code: 'UNAUTHENTICATED', message: 'Sesi tidak sah atau kedaluwarsa' };

/** Kumpulan rahasia uji (token, tiket, email, sandi) untuk audit kebocoran di akhir suite. */
const issuedTokens = new Set();
const sensitiveAuth = new Set();
const failedProbes = [];

const trackResponse = (r) => {
  if (r.json?.accessToken) issuedTokens.add(r.json.accessToken);
  if (r.json?.refreshToken) issuedTokens.add(r.json.refreshToken);
  if (r.json?.details?.changeTicket) issuedTokens.add(r.json.details.changeTicket);
  if (Array.isArray(r.json?.tenants)) {
    for (const item of r.json.tenants) {
      if (item?.loginTicket) issuedTokens.add(item.loginTicket);
    }
  }
  return r;
};

const trackedLogin = async (email, password) => trackResponse(await boLogin(email, password));
const trackedSelect = async (loginTicket, extra = {}) =>
  trackResponse(await selectTenant(loginTicket, extra));
const trackedRefresh = async (refreshToken) => trackResponse(await boRefresh(refreshToken));

const dbGuard = (t, ...tokens) => {
  if (guard(t, ...tokens)) return true;
  if (!DB) return (t.skip('E2E_DB_URL kosong'), true);
  return false;
};

/**
 * Uji yang butuh JWT bertanda tangan SAH (kunci API uji `E2E_AUTH_JWT_KEYS`). Env kosong → skip EKSPLISIT beralasan
 * (pola `e1-sit00.security.test.mjs`), bukan lulus diam-diam. Dipakai di subtest agar bagian lain tetap berjalan.
 */
const JWT_KEYS_SKIP =
  'E2E_AUTH_JWT_KEYS kosong (kunci API uji lokal) — JWT bertanda tangan sah tidak bisa dibuat';
const needJwtKeys = (t) => {
  if (process.env.E2E_AUTH_JWT_KEYS?.split(',')[0]?.trim()) return false;
  t.skip(JWT_KEYS_SKIP);
  return true;
};
/** `signTestJwt` yang wajib berhasil (dipanggil setelah `needJwtKeys`). */
const mustSign = (claims, opts) => {
  const tok = signTestJwt(claims, opts);
  assert.ok(tok, 'signTestJwt mengembalikan null walau E2E_AUTH_JWT_KEYS terisi');
  return tok;
};

const is401Generic = (r) => {
  assert.equal(r.status, 401, r.status === 200 ? 'token masih diterima (HTTP 200)' : r.text);
  assert.deepEqual(r.json, GENERIC_401, `penolakan sesi harus seragam: ${r.text}`);
};

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const responseShape = (r) => ({
  status: r.status,
  body: r.text,
  headers: [...r.headers.keys()].filter((k) => !['date', 'x-request-id'].includes(k)).sort(),
});

const reuseAudits = (familyId) =>
  q(
    `select actor_user_id, actor_device_id, entity_id from platform.audit_log
      where action = 'auth.refresh_reuse' and after->>'familyId' = ${lit(familyId)}`,
  );

const revokedAudits = (familyId) =>
  q(
    `select after->>'reason', entity_id from platform.audit_log
      where action = 'auth.session_revoked' and after->>'familyId' = ${lit(familyId)}`,
  );

after(() => {
  if (DB) {
    setPlatformSetting('auth.password_max_attempts', 10);
    setPlatformSetting('auth.password_lock_minutes', 15);
  }
});

describe('CORE_IAM-005 · enumerasi akun, waktu dummy-hash, & lockout', () => {
  test('respons 401 LOGIN_FAILED byte-identik (tanpa details, bukan 423) untuk unknown / sandi salah / disabled / terkunci / must_change / 0-anggota', async (t) => {
    if (dbGuard(t)) return;
    const active = await createAccount([[ID.tenantA, ID.rina]], { tag: 'enum-ok' });
    const disabled = await createAccount([[ID.tenantA, ID.sari]], {
      status: 'disabled',
      tag: 'enum-off',
    });
    const locked = await createAccount([[ID.tenantA, ID.bima]], { tag: 'enum-lock' });
    lockAccount(locked.id, '15 minutes');
    const mustChange = await createAccount([[ID.tenantA, ID.joko]], {
      must: true,
      tag: 'enum-must',
    });
    const noMember = await createAccount([], { tag: 'enum-none' });
    const unknownEmail = randomEmail('enum-unk');
    const wrongPw = randomPassword();

    for (const acc of [active, disabled, locked, mustChange, noMember]) {
      sensitiveAuth.add(acc.email);
      sensitiveAuth.add(acc.password);
    }
    sensitiveAuth.add(unknownEmail);
    sensitiveAuth.add(wrongPw);

    const probes = [
      ['bad_password', active.email, wrongPw],
      ['unknown', unknownEmail, active.password],
      ['disabled', disabled.email, disabled.password],
      ['locked', locked.email, locked.password],
      ['bad_password', mustChange.email, wrongPw],
      ['bad_password', noMember.email, wrongPw],
    ];

    const shapes = [];
    for (const [reason, email, pw] of probes) {
      const r = await trackedLogin(email, pw);
      assert.equal(r.status, 401, `harus 401, bukan ${String(r.status)} (${reason}): ${r.text}`);
      assert.deepEqual(r.json, LOGIN_FAILED);
      assert.equal('details' in r.json, false, 'LOGIN_FAILED tidak boleh punya details');
      assert.match(r.headers.get('cache-control') ?? '', /no-store/);
      shapes.push(responseShape(r));
      failedProbes.push({ reason, email });
    }
    for (const s of shapes.slice(1)) {
      assert.deepEqual(s, shapes[0], 'status/body/header antar kasus gagal harus byte-identik');
    }
  });

  test('waktu respons dummy-hash (unknown / disabled / terkunci) setara jalur argon2id sandi salah (tanpa fast-path)', async (t) => {
    if (dbGuard(t)) return;
    // Pastikan batas gagal cukup tinggi agar akun aktif tidak terkunci selama sampling.
    setPlatformSetting('auth.password_max_attempts', 50);
    try {
      const active = await createAccount([[ID.tenantA, ID.rina]], { tag: 'time-ok' });
      const disabled = await createAccount([[ID.tenantA, ID.sari]], {
        status: 'disabled',
        tag: 'time-off',
      });
      const locked = await createAccount([[ID.tenantA, ID.bima]], { tag: 'time-lock' });
      lockAccount(locked.id, '15 minutes');
      const unknown = randomEmail('time-unk');
      const wrong = randomPassword();

      const measure = async (email, password) => {
        const t0 = performance.now();
        const r = await trackedLogin(email, password);
        const dt = performance.now() - t0;
        assert.equal(r.status, 401);
        return dt;
      };

      // Warm-up 1× per jalur agar JIT/pool tidak membiaskan sampel.
      await measure(active.email, wrong);
      await measure(unknown, wrong);

      const samples = { badPw: [], unknown: [], disabled: [], locked: [] };
      const ROUNDS = 5;
      for (let i = 0; i < ROUNDS; i++) {
        samples.badPw.push(await measure(active.email, wrong));
        samples.unknown.push(await measure(unknown, wrong));
        samples.disabled.push(await measure(disabled.email, disabled.password));
        samples.locked.push(await measure(locked.email, locked.password));
      }
      const med = Object.fromEntries(
        Object.entries(samples).map(([k, v]) => [k, Math.round(median(v) * 10) / 10]),
      );
      t.diagnostic(`median ms (${String(ROUNDS)}×): ${JSON.stringify(med)}`);

      // argon2id (m=64 MiB, t=3, p=4) memakan ≥10 ms pada mesin modern; fast-path tanpa hash <5 ms.
      // Cek bahwa ketiga jalur tanpa hash memakan ≥50% waktu jalur hash nyata (menangkap bypass dummy-hash).
      assert.ok(med.badPw >= 10, `baseline argon2id terlalu cepat (${String(med.badPw)} ms)`);
      for (const k of ['unknown', 'disabled', 'locked']) {
        assert.ok(
          med[k] >= med.badPw * 0.5,
          `indikasi timing oracle: jalur ${k} (${String(med[k])} ms) jauh lebih cepat dari badPw (${String(med.badPw)} ms)`,
        );
      }
    } finally {
      setPlatformSetting('auth.password_max_attempts', 10);
    }
  });

  test('normalisasi email (spasi + huruf besar) & sandi NFC; lockout 5× (non-default) + audit UUID nol + sandi benar saat terkunci tetap 401 + paralel mengunci tepat sekali', async (t) => {
    if (dbGuard(t)) return;
    setPlatformSetting('auth.password_max_attempts', 5);
    setPlatformSetting('auth.password_lock_minutes', 5);
    try {
      // 1) Normalisasi email + sandi NFC (é = U+00E9 vs e + U+0301 NFD).
      const nfcPw = `Kafe\u00e9-${randomBytes(8).toString('base64url')}`;
      const nfdPw = nfcPw.normalize('NFD');
      assert.notEqual(nfcPw, nfdPw);
      // Tulis hash versi NFC (fixture) lalu login dengan NFD + email kapital ber-spasi.
      const accNfc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'nfc' });
      await setAccountPassword(accNfc.id, nfcPw);
      const mixedEmail = `  ${accNfc.email.toUpperCase()}  `;
      const ok = await trackedLogin(mixedEmail, nfdPw);
      assert.equal(ok.status, 200, ok.text);
      assert.equal(ok.json.next, 'session');

      // 2) Lockout sekuensial: 5× salah → terkunci ~5 mnt, 1 audit UUID nol, sandi benar saat terkunci 401 tanpa perpanjang kunci.
      const accLock = await createAccount([[ID.tenantA, ID.rina]], { tag: 'lock' });
      const wrong = randomPassword();
      for (let i = 0; i < 5; i++) {
        const r = await trackedLogin(accLock.email, wrong);
        assert.equal(r.status, 401);
        assert.deepEqual(r.json, LOGIN_FAILED);
      }
      const [cntAfterLock, lockedUntil1] = accountRow(accLock.id);
      assert.equal(cntAfterLock, '0', 'failed_login_count direset saat kunci aktif');
      assert.ok(lockedUntil1, 'login_locked_until harus terisi');
      const lockDiffSec = (Date.parse(lockedUntil1) - Date.now()) / 1000;
      assert.ok(
        lockDiffSec >= 270 && lockDiffSec <= 330,
        `login_locked_until harus ~5 mnt (${String(Math.round(lockDiffSec))} dtk)`,
      );
      assert.equal(passwordLockedAudits(accLock.id), 1, 'tepat 1 audit auth.password_locked');

      // Sandi benar saat terkunci → 401 LOGIN_FAILED, login_locked_until tidak berubah.
      const duringLock = await trackedLogin(accLock.email, accLock.password);
      assert.equal(duringLock.status, 401);
      assert.deepEqual(duringLock.json, LOGIN_FAILED);
      assert.equal(accountRow(accLock.id)[1], lockedUntil1, 'kunci tidak boleh diperpanjang');

      // Kunci dimundurkan 1 dtk ke masa lalu → sandi benar langsung 200.
      q(
        `update platform.account set login_locked_until = now() - interval '1 second' where id = ${lit(accLock.id)}`,
      );
      const afterUnlock = await trackedLogin(accLock.email, accLock.password);
      assert.equal(afterUnlock.status, 200, afterUnlock.text);

      // 3) Brute force paralel (8× salah serentak dari hitungan 0, batas=5) → terkunci tepat sekali, 1 audit.
      const par = await createAccount([[ID.tenantA, ID.sari]], { tag: 'par-lock' });
      const res = await Promise.all(
        Array.from({ length: 8 }, () => trackedLogin(par.email, wrong)),
      );
      for (const r of res) {
        assert.equal(r.status, 401);
        assert.deepEqual(r.json, LOGIN_FAILED);
      }
      assert.ok(accountRow(par.id)[1], 'akun harus terkunci setelah 8 percobaan paralel');
      assert.equal(
        passwordLockedAudits(par.id),
        1,
        'percobaan paralel mengunci tepat sekali (1 audit)',
      );

      // 4) Nilai setelan di luar rentang (auth.password_max_attempts=3 < min 5) → fallback default 10 (5× salah tidak mengunci).
      setPlatformSetting('auth.password_max_attempts', 3);
      const fallback = await createAccount([[ID.tenantA, ID.rina]], { tag: 'oob-set' });
      for (let i = 0; i < 5; i++) {
        assert.equal((await trackedLogin(fallback.email, wrong)).status, 401);
      }
      assert.equal(
        accountRow(fallback.id)[1],
        '',
        'setelan <5 harus jatuh ke default 10 (belum terkunci pada 5×)',
      );
      assert.equal(passwordLockedAudits(fallback.id), 0);

      // 5) Input strict POST /auth/login: tenantId/role tambahan, sandi >128, email bukan format sah → 400 VALIDATION.
      for (const badBody of [
        { email: fallback.email, password: wrong, tenantId: ID.tenantB },
        { email: fallback.email, password: wrong, tenant_id: ID.tenantB },
        { email: fallback.email, password: 'x'.repeat(129) },
        { email: "' OR '1'='1", password: wrong },
      ]) {
        assertApiError(await call('POST', '/auth/login', { body: badBody }), 400, 'VALIDATION');
      }
    } finally {
      setPlatformSetting('auth.password_max_attempts', 10);
      setPlatformSetting('auth.password_lock_minutes', 15);
    }
  });
});

describe('CORE_IAM-005 · replay/reuse loginTicket, changeTicket, & pagar DB sys_fn', () => {
  test('multi-tenant: loginTicket berbagi 1 jti sekali pakai; pakai B → replay B & tiket A 401; balapan 5 paralel → tepat 1× 200', async (t) => {
    if (dbGuard(t)) return;
    const acc = await createAccount(
      [
        [ID.tenantA, ID.rina],
        [ID.tenantB, ID.andi],
      ],
      { tag: 'multi-jti' },
    );
    const l1 = await trackedLogin(acc.email, acc.password);
    assert.equal(l1.status, 200, l1.text);
    assert.equal(l1.json.next, 'select_tenant');
    const byTid = new Map(l1.json.tenants.map((x) => [x.tenantId, x.loginTicket]));
    assert.deepEqual([...byTid.keys()].sort(), [ID.tenantA, ID.tenantB].sort());

    const [, cA] = jwtParts(byTid.get(ID.tenantA));
    const [, cB] = jwtParts(byTid.get(ID.tenantB));
    assert.equal(cA.jti, cB.jti, 'semua tiket satu login berbagi satu jti');
    assert.equal(cA.typ, 'login_ticket');
    assert.equal(cA.tid, ID.tenantA);
    assert.equal(cB.tid, ID.tenantB);

    // Body strict: tenantId/tenant_id/outletId tambahan → 400 VALIDATION, tiket TIDAK terkonsumsi.
    for (const extra of [
      { tenantId: ID.tenantA },
      { tenant_id: ID.tenantA },
      { outletId: ID.outletA },
    ]) {
      const bad = await trackedSelect(byTid.get(ID.tenantB), extra);
      assertApiError(bad, 400, 'VALIDATION');
    }

    // Tukar tiket B → 200 sesi tid=B; replay B → 401; tiket A (jti sama) → 401.
    const selB = await trackedSelect(byTid.get(ID.tenantB));
    assert.equal(selB.status, 200, selB.text);
    assert.equal(jwtParts(selB.json.accessToken)[1].tid, ID.tenantB);
    assertApiError(await trackedSelect(byTid.get(ID.tenantB)), 401, 'UNAUTHENTICATED');
    assertApiError(await trackedSelect(byTid.get(ID.tenantA)), 401, 'UNAUTHENTICATED');

    // Balapan 5 panggilan paralel select-tenant (campuran tiket A dan B dari 1 login) → tepat 1× 200, 4× 401.
    const l2 = await trackedLogin(acc.email, acc.password);
    const tA2 = l2.json.tenants.find((x) => x.tenantId === ID.tenantA).loginTicket;
    const tB2 = l2.json.tenants.find((x) => x.tenantId === ID.tenantB).loginTicket;
    const race = await Promise.all([
      trackedSelect(tA2),
      trackedSelect(tB2),
      trackedSelect(tA2),
      trackedSelect(tB2),
      trackedSelect(tA2),
    ]);
    assert.deepEqual(
      race.map((r) => r.status).sort(),
      [200, 401, 401, 401, 401],
      'tiket sekali pakai harus atomik di bawah balapan paralel',
    );
  });

  test('tiket dimodifikasi (tid diubah / alg:none / rusak), kedaluwarsa, token_version naik, akun disabled, & changeTicket disalahgunakan → 401', async (t) => {
    if (dbGuard(t)) return;
    const acc = await createAccount(
      [
        [ID.tenantA, ID.rina],
        [ID.tenantB, ID.andi],
      ],
      { tag: 'tkt-abuse' },
    );
    const l = await trackedLogin(acc.email, acc.password);
    const tA = l.json.tenants.find((x) => x.tenantId === ID.tenantA).loginTicket;
    const [hdr, pay, sig] = jwtParts(tA);

    // 1) Manipulasi JWT, alg:none, & tanda tangan kunci Ed25519 penyerang (kid sama) → 401 (tanpa mengonsumsi grant).
    const forgedTid = `${b64url(hdr)}.${b64url({ ...pay, tid: ID.tenantB })}.${sig}`;
    const algNone = `${b64url({ ...hdr, alg: 'none' })}.${b64url(pay)}.`;
    const rogueKey = generateKeyPairSync('ed25519').privateKey;
    const rogueInput = `${b64url(hdr)}.${b64url({ ...pay, tid: ID.tenantB })}`;
    const rogueSigned = `${rogueInput}.${sign(null, Buffer.from(rogueInput), rogueKey).toString('base64url')}`;
    for (const bad of [forgedTid, algNone, rogueSigned, `${b64url(hdr)}.${b64url(pay)}.AAAA`]) {
      assertApiError(await trackedSelect(bad), 401, 'UNAUTHENTICATED');
    }
    // Tiket dipakai sebagai Bearer di /bo/me & /pos/orders, atau sebagai refreshToken → 401.
    assertApiError(await boMe(tA), 401, 'UNAUTHENTICATED');
    assertApiError(await order(`Bearer ${tA}`, cartA(100000)), 401, 'UNAUTHENTICATED');
    assertApiError(await trackedRefresh(tA), 401, 'UNAUTHENTICATED');

    // 2) Grant kedaluwarsa di DB → 401.
    q(
      `update platform.account_login_grant set expires_at = now() - interval '1 second' where id = ${lit(pay.jti)}`,
    );
    assertApiError(await trackedSelect(tA), 401, 'UNAUTHENTICATED');

    // 3) JWT exp lewat (bertanda tangan sah) → 401 walau grant belum kedaluwarsa.
    await t.test(
      'loginTicket JWT exp lewat (bertanda tangan sah, grant masih berlaku) → 401',
      async (st) => {
        if (needJwtKeys(st)) return;
        const lExp = await trackedLogin(acc.email, acc.password);
        assert.equal(lExp.status, 200, lExp.text);
        const [, payExp] = jwtParts(lExp.json.tenants[0].loginTicket);
        const expiredSigned = mustSign(payExp, {
          iat: Math.floor(Date.now() / 1000) - 600,
          exp: Math.floor(Date.now() / 1000) - 10,
        });
        assertApiError(await trackedSelect(expiredSigned), 401, 'UNAUTHENTICATED');
      },
    );

    // 4) token_version naik sebelum select-tenant → 401.
    const lVer = await trackedLogin(acc.email, acc.password);
    bumpTokenVersion(acc.id);
    assertApiError(await trackedSelect(lVer.json.tenants[0].loginTicket), 401, 'UNAUTHENTICATED');

    // 5) Akun disabled sebelum select-tenant → 401.
    const accOff = await createAccount(
      [
        [ID.tenantA, ID.rina],
        [ID.tenantB, ID.andi],
      ],
      { tag: 'tkt-off' },
    );
    const lOff = await trackedLogin(accOff.email, accOff.password);
    q(`update platform.account set status = 'disabled' where id = ${lit(accOff.id)}`);
    assertApiError(await trackedSelect(lOff.json.tenants[0].loginTicket), 401, 'UNAUTHENTICATED');

    // 6) must_change_password → 403 PASSWORD_CHANGE_REQUIRED + changeTicket (tanpa tid) ditolak di select-tenant, /bo/me, /pos/orders.
    const accMust = await createAccount([[ID.tenantA, ID.rina]], { must: true, tag: 'tkt-must' });
    const lMust = await trackedLogin(accMust.email, accMust.password);
    assertApiError(lMust, 403, 'PASSWORD_CHANGE_REQUIRED');
    assert.ok(
      !lMust.text.includes('accessToken'),
      'must_change_password tidak boleh memberi token',
    );
    const ct = lMust.json.details.changeTicket;
    assert.equal(jwtParts(ct)[1].tid, undefined, 'changeTicket tidak boleh membawa tid');
    assertApiError(await trackedSelect(ct), 401, 'UNAUTHENTICATED');
    assertApiError(await boMe(ct), 401, 'UNAUTHENTICATED');
    assertApiError(await order(`Bearer ${ct}`, cartA(100000)), 401, 'UNAUTHENTICATED');
  });

  test('pagar DB role app: record(true) tanpa lookup ditolak; fungsi account_* dalam konteks tenant ditolak 42501; tabel account & grant tanpa hak', async (t) => {
    if (dbGuard(t)) return;
    if (!APP_DB) return t.skip('E2E_APP_DB_URL kosong');
    const fakeRec = JSON.parse(
      q1(`select platform.account_login_record(${lit(uuidv7())}::uuid, true)`, APP_DB),
    );
    assert.deepEqual(fakeRec, { ok: false, reason: 'bad_challenge' });

    const ctxA = `select set_config('app.tenant_id', ${lit(ID.tenantA)}, true);`;
    for (const fnCall of [
      `select platform.account_login_lookup('x@contoh.id')`,
      `select platform.account_login_record(${lit(uuidv7())}::uuid, false)`,
      `select platform.account_ticket_redeem(${lit(uuidv7())}::uuid, ${lit(uuidv7())}::uuid, 1, false)`,
      `select platform.account_auth_state(${lit(uuidv7())}::uuid)`,
    ]) {
      assert.match(
        qErr(`begin; ${ctxA} ${fnCall}; commit;`, APP_DB) ?? '',
        /harus di luar konteks tenant/,
      );
    }
    for (const tbl of ['platform.account', 'platform.account_login_grant']) {
      assert.match(qErr(`select count(*) from ${tbl}`, APP_DB) ?? '', /permission denied/);
    }
    // Fungsi pembantu internal tidak boleh bisa dipanggil role app.
    assert.match(
      qErr(`select platform.account_memberships_(${lit(uuidv7())}::uuid)`, APP_DB) ?? '',
      /permission denied/,
    );
  });
});

describe('CORE_IAM-005 · select-tenant ke brand bukan anggota (403 NOT_A_MEMBER)', () => {
  test('keanggotaan dicabut / tenant closed / iam.user disabled / tiket bertanda tangan untuk brand bukan anggota → 403 NOT_A_MEMBER & tiket hangus', async (t) => {
    if (dbGuard(t)) return;
    const tC = createTenant('active');
    const tD = createTenant('active');
    const tSusp = createTenant('suspended');
    const tForeign = createTenant('active');

    // 1) Keanggotaan dicabut setelah login sebelum select-tenant → 403 NOT_A_MEMBER, tiket lain ikut hangus.
    const accRev = await createAccount(
      [
        [ID.tenantA, ID.rina],
        [tC.tenantId, tC.userId],
      ],
      { tag: 'notmem-rev' },
    );
    const l1 = await trackedLogin(accRev.email, accRev.password);
    const map1 = new Map(l1.json.tenants.map((x) => [x.tenantId, x.loginTicket]));
    q(
      `update platform.user_tenant_membership set status = 'revoked'
        where account_id = ${lit(accRev.id)} and tenant_id = ${lit(tC.tenantId)}`,
    );
    assertApiError(await trackedSelect(map1.get(tC.tenantId)), 403, 'NOT_A_MEMBER');
    assertApiError(await trackedSelect(map1.get(ID.tenantA)), 401, 'UNAUTHENTICATED');

    // 2) Tenant berubah menjadi closed sebelum select-tenant → 403 NOT_A_MEMBER, tiket hangus.
    const accClosed = await createAccount(
      [
        [ID.tenantA, ID.rina],
        [tD.tenantId, tD.userId],
      ],
      { tag: 'notmem-cls' },
    );
    const l2 = await trackedLogin(accClosed.email, accClosed.password);
    const map2 = new Map(l2.json.tenants.map((x) => [x.tenantId, x.loginTicket]));
    q(`update platform.tenant set status = 'closed' where id = ${lit(tD.tenantId)}`);
    assertApiError(await trackedSelect(map2.get(tD.tenantId)), 403, 'NOT_A_MEMBER');
    assertApiError(await trackedSelect(map2.get(ID.tenantA)), 401, 'UNAUTHENTICATED');

    // 3) iam.user di brand pilihan menjadi disabled sebelum select-tenant → 403 NOT_A_MEMBER, tiket hangus.
    const inactiveUserId = createUser(ID.tenantB, 'QA Nonaktif');
    const accUserOff = await createAccount(
      [
        [ID.tenantA, ID.rina],
        [ID.tenantB, inactiveUserId],
      ],
      { tag: 'notmem-usr' },
    );
    const l3 = await trackedLogin(accUserOff.email, accUserOff.password);
    const map3 = new Map(l3.json.tenants.map((x) => [x.tenantId, x.loginTicket]));
    q(`update iam."user" set status = 'disabled' where id = ${lit(inactiveUserId)}`);
    assertApiError(await trackedSelect(map3.get(ID.tenantB)), 403, 'NOT_A_MEMBER');
    assertApiError(await trackedSelect(map3.get(ID.tenantA)), 401, 'UNAUTHENTICATED');

    // 4) Tiket bertanda tangan sah (dengan jti grant sah) tetapi tid = brand bukan anggota → 403 NOT_A_MEMBER & tiket hangus.
    const accForge = await createAccount(
      [
        [ID.tenantA, ID.rina],
        [tSusp.tenantId, tSusp.userId],
      ],
      { tag: 'notmem-tid' },
    );
    await t.test(
      'tiket bertanda tangan sah dengan tid brand bukan anggota → 403 NOT_A_MEMBER & tiket hangus',
      async (st) => {
        if (needJwtKeys(st)) return;
        const l4 = await trackedLogin(accForge.email, accForge.password);
        assert.equal(l4.status, 200, l4.text);
        const tA4 = l4.json.tenants.find((x) => x.tenantId === ID.tenantA).loginTicket;
        const [, pay4] = jwtParts(tA4);
        const forgedMember = mustSign(
          {
            typ: 'login_ticket',
            aid: accForge.id,
            tokenVersion: pay4.tokenVersion,
            jti: pay4.jti,
            tid: tForeign.tenantId,
          },
          { exp: Math.floor(Date.now() / 1000) + 300 },
        );
        assertApiError(await trackedSelect(forgedMember), 403, 'NOT_A_MEMBER');
        assertApiError(await trackedSelect(tA4), 401, 'UNAUTHENTICATED');
      },
    );

    // 5) Tenant suspended tetap boleh masuk (200, hanya-baca BR-01-13).
    const l5 = await trackedLogin(accForge.email, accForge.password);
    const tSuspTicket = l5.json.tenants.find((x) => x.tenantId === tSusp.tenantId).loginTicket;
    const selSusp = await trackedSelect(tSuspTicket);
    assert.equal(selSusp.status, 200, selSusp.text);
    const meSusp = await boMe(selSusp.json.accessToken);
    assert.equal(meSusp.status, 200, meSusp.text);
    assert.equal(meSusp.json.tenant.status, 'suspended');

    // 6) Akun 0 keanggotaan aktif, satu-satunya tenant closed, atau satu-satunya iam.user disabled → 403 NO_ACTIVE_MEMBERSHIP.
    const accEmpty = await createAccount([], { tag: 'no-mem' });
    assertApiError(
      await trackedLogin(accEmpty.email, accEmpty.password),
      403,
      'NO_ACTIVE_MEMBERSHIP',
    );
    const tOnlyClosed = createTenant('closed');
    const accOnlyClosed = await createAccount([[tOnlyClosed.tenantId, tOnlyClosed.userId]], {
      tag: 'only-cls',
    });
    assertApiError(
      await trackedLogin(accOnlyClosed.email, accOnlyClosed.password),
      403,
      'NO_ACTIVE_MEMBERSHIP',
    );
    const disUser = createUser(ID.tenantA, 'QA Disabled Only');
    q(`update iam."user" set status = 'disabled' where id = ${lit(disUser)}`);
    const accOnlyDisUser = await createAccount([[ID.tenantA, disUser]], { tag: 'only-dis' });
    assertApiError(
      await trackedLogin(accOnlyDisUser.email, accOnlyDisUser.password),
      403,
      'NO_ACTIVE_MEMBERSHIP',
    );
  });
});

describe('CORE_IAM-005 · isolasi lintas kind (token backoffice ↔ endpoint POS)', () => {
  test('access token backoffice ditolak (401) di semua endpoint POS/perangkat; token POS PIN & perangkat ditolak (401) di /bo/me', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const acc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'kind-bo' });
    const bo = trackResponse({ json: await boSession(acc) }).json;
    const boAuth = `Bearer ${bo.accessToken}`;
    const posRina = await bearer(T.kota, ID.rina, PIN.rina);

    // 1) Token backoffice (Owner Rina) ke semua endpoint POS/perangkat → 401.
    const posEndpoints = [
      ['POST', '/pos/orders', { body: cartA(100000), headers: { 'idempotency-key': uuidv7() } }],
      ['GET', '/pos/catalog', {}],
      ['GET', '/pos/staff', {}],
      ['GET', '/shifts/current', {}],
      ['POST', '/shifts/open', { body: { id: uuidv7(), openingFloat: 0 } }],
      ['POST', `/iam/users/${ID.sari}/pin-unlock`, { body: { reason: 'uji lintas kind' } }],
      ['GET', `/outlets/${ID.outletA}/modules`, {}],
      ['GET', `/outlets/${ID.outletA}/stream`, {}],
    ];
    for (const [method, path, opts] of posEndpoints) {
      const r = await call(method, path, { ...opts, auth: boAuth });
      assert.equal(r.status, 401, `token backoffice lolos di ${method} ${path}: ${r.text}`);
    }
    // Sebagai skema Device juga ditolak.
    assert.equal(
      (await call('GET', '/pos/staff', { auth: `Device ${bo.accessToken}` })).status,
      401,
    );

    // 2) Token POS PIN (termasuk milik Owner Rina!), token perangkat, dan refresh token backoffice ke GET /bo/me → 401.
    for (const auth of [
      posRina,
      `Device ${T.kota}`,
      `Bearer ${T.kota}`,
      `Bearer ${bo.refreshToken}`,
    ]) {
      const r = await call('GET', '/bo/me', { auth });
      assertApiError(r, 401, 'UNAUTHENTICATED');
    }
  });

  test('cross-kind /auth/refresh & /auth/logout: refresh token backoffice dengan Device header (dan POS refresh token tanpa Device) ditolak tanpa mengubah sesi', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const acc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'kind-ref' });
    const bo = trackResponse({ json: await boSession(acc) }).json;
    const pinRes = await pinLogin(T.kota, ID.sari, PIN.sari);
    assert.equal(pinRes.status, 200, pinRes.text);
    const posRef = pinRes.json.refreshToken;
    issuedTokens.add(posRef);

    // 1) Refresh token backoffice dikirim lewat jalur POS (`Device` header) → 401; logout lewat `Device` → 204 tanpa mencabut sesi backoffice.
    is401Generic(
      await call('POST', '/auth/refresh', {
        auth: `Device ${T.kota}`,
        body: { refreshToken: bo.refreshToken },
      }),
    );
    assert.equal(
      (
        await call('POST', '/auth/logout', {
          auth: `Device ${T.kota}`,
          body: { refreshToken: bo.refreshToken },
        })
      ).status,
      204,
    );
    assert.equal(
      boSessionRow(bo.refreshToken)[0],
      'active',
      'sesi backoffice tidak boleh tersentuh jalur POS',
    );

    // 2) Refresh token POS dikirim lewat jalur backoffice (tanpa header `Device`) → 401; logout tanpa `Device` → 401; sesi POS tetap aktif.
    is401Generic(await trackedRefresh(posRef));
    is401Generic(await boLogout(posRef));
    assert.equal(
      boSessionRow(posRef)[0],
      'active',
      'sesi POS tidak boleh tersentuh jalur backoffice',
    );

    // 3) Header `Bearer` di /auth/refresh backoffice → 401.
    assert.equal(
      (
        await call('POST', '/auth/refresh', {
          auth: `Bearer ${bo.accessToken}`,
          body: { refreshToken: bo.refreshToken },
        })
      ).status,
      401,
    );

    // Keduanya masih hidup pada jalurnya sendiri.
    assert.equal((await trackedRefresh(bo.refreshToken)).status, 200);
    assert.equal(
      (
        await call('POST', '/auth/refresh', {
          auth: `Device ${T.kota}`,
          body: { refreshToken: posRef },
        })
      ).status,
      200,
    );
  });
});

describe('CORE_IAM-005 · refresh backoffice, balapan (lockFamily), & pencabutan', () => {
  test('rotasi normal, no-store, klaim JWT (tanpa oid/did), DB hanya SHA-256, tenggang 2× → family revoked, 5 paralel → 2×200 + 3×401', async (t) => {
    if (dbGuard(t)) return;
    const acc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'ref-rot' });
    const s = trackResponse({ json: await boSession(acc) }).json;

    // Body strict: tenantId/outletId di refresh/logout → 400 tanpa konsumsi token.
    for (const extra of [{ tenantId: ID.tenantB }, { outletId: ID.outletB }]) {
      assertApiError(
        await call('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken, ...extra } }),
        400,
        'VALIDATION',
      );
      assertApiError(
        await call('POST', '/auth/logout', { body: { refreshToken: s.refreshToken, ...extra } }),
        400,
        'VALIDATION',
      );
    }
    assert.equal(boSessionRow(s.refreshToken)[0], 'active');

    const r1 = await trackedRefresh(s.refreshToken);
    assert.equal(r1.status, 200, r1.text);
    assert.match(r1.headers.get('cache-control') ?? '', /no-store/);
    const [, c] = jwtParts(r1.json.accessToken);
    assert.deepEqual(
      { kind: c.kind, sub: c.sub, tid: c.tid, aid: c.aid, oid: c.oid, did: c.did },
      {
        kind: 'backoffice',
        sub: ID.rina,
        tid: ID.tenantA,
        aid: acc.id,
        oid: undefined,
        did: undefined,
      },
    );
    assert.equal(c.exp - c.iat, 900);
    assert.equal(
      q1(
        `select count(*) from iam.auth_session where refresh_token_hash in (${lit(s.refreshToken)}, ${lit(r1.json.refreshToken)})`,
      ),
      '0',
      'DB tidak boleh menyimpan refresh token mentah',
    );
    const dbRow = boSessionRow(r1.json.refreshToken);
    assert.deepEqual(dbRow.slice(0, 6), ['active', 'f', dbRow[2], 'backoffice', '', acc.id]);

    // Tenggang dipakai 2× → 200, 200, lalu 401 + family revoked + 1 audit.
    const s2 = trackResponse({ json: await boSession(acc) }).json;
    const fam2 = boSessionRow(s2.refreshToken)[2];
    const g1 = await trackedRefresh(s2.refreshToken);
    const g2 = await trackedRefresh(s2.refreshToken);
    assert.deepEqual([g1.status, g2.status], [200, 200]);
    is401Generic(await trackedRefresh(s2.refreshToken));
    assert.deepEqual([...new Set(boFamilyStatuses(fam2))], ['revoked']);
    is401Generic(await trackedRefresh(g1.json.refreshToken));
    is401Generic(await trackedRefresh(g2.json.refreshToken));
    assert.equal(reuseAudits(fam2).length, 1);

    // 5 refresh paralel dengan token aktif sama → tepat 2× 200, 3× 401, family revoked, 1 audit.
    const s3 = trackResponse({ json: await boSession(acc) }).json;
    const fam3 = boSessionRow(s3.refreshToken)[2];
    const par = await Promise.all(Array.from({ length: 5 }, () => trackedRefresh(s3.refreshToken)));
    assert.deepEqual(par.map((x) => x.status).sort(), [200, 200, 401, 401, 401]);
    assert.deepEqual([...new Set(boFamilyStatuses(fam3))], ['revoked']);
    assert.equal(reuseAudits(fam3).length, 1);
    for (const ok of par.filter((x) => x.status === 200))
      is401Generic(await trackedRefresh(ok.json.refreshToken));

    // Logout idempoten (204 ×2) → refresh 401 tanpa audit pakai ulang.
    const s4 = trackResponse({ json: await boSession(acc) }).json;
    const fam4 = boSessionRow(s4.refreshToken)[2];
    assert.equal((await boLogout(s4.refreshToken)).status, 204);
    assert.equal((await boLogout(s4.refreshToken)).status, 204);
    is401Generic(await trackedRefresh(s4.refreshToken));
    assert.equal(reuseAudits(fam4).length, 0);
  });

  test('balapan lockFamily: logout di belakang rotasi, refresh di belakang logout, pakai ulang vs rotasi → nol token hidup', async (t) => {
    if (dbGuard(t)) return;
    const acc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'race-fam' });

    // 1) Logout tertahan di belakang rotasi (kunci baris token): rotasi 200, logout 204, SEMUA baris family revoked.
    {
      const r1 = (await boSession(acc)).refreshToken;
      issuedTokens.add(r1);
      const fam = boSessionRow(r1)[2];
      const lock = await holdLock(
        `select 1 from iam.auth_session where refresh_token_hash = ${lit(sha256(r1))} for update`,
      );
      let rot;
      let out;
      try {
        rot = trackedRefresh(r1);
        await waitAppBlocked(1);
        out = boLogout(r1);
        await waitAppBlocked(2);
      } finally {
        await lock.release();
      }
      const [a, b] = await Promise.all([rot, out]);
      assert.deepEqual([a.status, b.status], [200, 204]);
      assert.deepEqual(boFamilyStatuses(fam), ['revoked', 'revoked']);
      is401Generic(await trackedRefresh(a.json.refreshToken));
    }

    // 2) Refresh tertahan di belakang logout: logout 204, refresh 401, tanpa baris baru.
    {
      const r1 = (await boSession(acc)).refreshToken;
      issuedTokens.add(r1);
      const fam = boSessionRow(r1)[2];
      const lock = await holdLock(
        `select 1 from iam.auth_session where refresh_token_hash = ${lit(sha256(r1))} for update`,
      );
      let out;
      let rot;
      try {
        out = boLogout(r1);
        await waitAppBlocked(1);
        rot = trackedRefresh(r1);
        await waitAppBlocked(2);
      } finally {
        await lock.release();
      }
      const [b, a] = await Promise.all([out, rot]);
      assert.deepEqual([a.status, b.status], [401, 204]);
      assert.deepEqual(boFamilyStatuses(fam), ['revoked']);
    }

    // 3) Pakai ulang bersamaan dengan rotasi token aktif S2: seluruh family (termasuk hasil rotasi S2) berakhir revoked.
    {
      const s1 = (await boSession(acc)).refreshToken;
      issuedTokens.add(s1);
      const fam = boSessionRow(s1)[2];
      const s2 = (await trackedRefresh(s1)).json.refreshToken;
      await trackedRefresh(s1); // tenggang terpakai
      const lock = await holdLock(
        `select 1 from iam.auth_session where refresh_token_hash = ${lit(sha256(s2))} for update`,
      );
      let rot;
      let reuse;
      try {
        rot = trackedRefresh(s2);
        await waitAppBlocked(1);
        reuse = trackedRefresh(s1);
        await waitAppBlocked(2);
      } finally {
        await lock.release();
      }
      const [a, b] = await Promise.all([rot, reuse]);
      assert.equal(b.status, 401);
      assert.deepEqual([...new Set(boFamilyStatuses(fam))], ['revoked']);
      if (a.status === 200) is401Generic(await trackedRefresh(a.json.refreshToken));
    }
  });

  test('balapan perubahan akun saat refresh tertahan di lockFamily (token_version naik & akun disabled) + user nonaktif → 401 & family revoked', async (t) => {
    if (dbGuard(t)) return;
    // 1) token_version naik saat refresh sudah membaca authState awal dan tertahan di lockFamily.
    const accVer = await createAccount([[ID.tenantA, ID.rina]], { tag: 'race-ver' });
    const rVer = (await boSession(accVer)).refreshToken;
    issuedTokens.add(rVer);
    const famVer = boSessionRow(rVer)[2];
    const lockVer = await holdLock(
      `select iam.auth_session_family_lock(${lit(ID.tenantA)}::uuid, ${lit(famVer)}::uuid)`,
    );
    let pVer;
    try {
      pVer = trackedRefresh(rVer);
      await waitAppBlocked(1);
      bumpTokenVersion(accVer.id);
    } finally {
      await lockVer.release();
    }
    is401Generic(await pVer);
    assert.deepEqual([...new Set(boFamilyStatuses(famVer))], ['revoked']);
    assert.deepEqual(revokedAudits(famVer), [['account_changed', ID.rina]]);

    // 2) Akun dinonaktifkan saat refresh tertahan di lockFamily.
    const accOff = await createAccount([[ID.tenantA, ID.rina]], { tag: 'race-off' });
    const sOff = trackResponse({ json: await boSession(accOff) }).json;
    const famOff = boSessionRow(sOff.refreshToken)[2];
    const lockOff = await holdLock(
      `select iam.auth_session_family_lock(${lit(ID.tenantA)}::uuid, ${lit(famOff)}::uuid)`,
    );
    let pOff;
    try {
      pOff = trackedRefresh(sOff.refreshToken);
      await waitAppBlocked(1);
      q(`update platform.account set status = 'disabled' where id = ${lit(accOff.id)}`);
    } finally {
      await lockOff.release();
    }
    is401Generic(await pOff);
    assert.deepEqual([...new Set(boFamilyStatuses(famOff))], ['revoked']);
    assert.deepEqual(revokedAudits(famOff), [['account_changed', ID.rina]]);
    // Access token akun disabled → /bo/me langsung 401.
    assertApiError(await boMe(sOff.accessToken), 401, 'UNAUTHENTICATED');

    // 3) iam.user dinonaktifkan → /bo/me 401 & refresh 401 + family revoked (user_inactive).
    const uId = createUser(ID.tenantA, 'QA User Off');
    const accU = await createAccount([[ID.tenantA, uId]], { tag: 'race-usr' });
    const sU = trackResponse({ json: await boSession(accU) }).json;
    const famU = boSessionRow(sU.refreshToken)[2];
    q(`update iam."user" set status = 'disabled' where id = ${lit(uId)}`);
    assertApiError(await boMe(sU.accessToken), 401, 'UNAUTHENTICATED');
    is401Generic(await trackedRefresh(sU.refreshToken));
    assert.deepEqual([...new Set(boFamilyStatuses(famU))], ['revoked']);
    assert.deepEqual(revokedAudits(famU), [['user_inactive', uId]]);
  });
});

describe('CORE_IAM-005 · isolasi tenant, RLS, sentinel UUID nol, & tanpa kebocoran rahasia', () => {
  test('multi-tenant /bo/me terisolasi, header tenant palsu diabaikan, logout A tidak mencabut B, refresh token klaim palsu (aid/tid/sid) ditolak', async (t) => {
    if (dbGuard(t)) return;
    const acc = await createAccount(
      [
        [ID.tenantA, ID.rina],
        [ID.tenantB, ID.andi],
      ],
      { tag: 'iso-multi' },
    );
    const lA = await trackedLogin(acc.email, acc.password);
    const sA = (
      await trackedSelect(lA.json.tenants.find((x) => x.tenantId === ID.tenantA).loginTicket)
    ).json;
    const lB = await trackedLogin(acc.email, acc.password);
    const sB = (
      await trackedSelect(lB.json.tenants.find((x) => x.tenantId === ID.tenantB).loginTicket)
    ).json;

    const meA = await boMe(sA.accessToken, {
      'x-tenant-id': ID.tenantB,
      'x-outlet-id': ID.outletB,
    });
    assert.equal(meA.status, 200, meA.text);
    assert.equal(meA.json.tenant.id, ID.tenantA);
    assert.ok(
      !meA.text.includes(ID.tenantB) && !meA.text.includes(ID.outletB),
      'data B bocor ke A',
    );

    const meB = await boMe(sB.accessToken, {
      'x-tenant-id': ID.tenantA,
      'x-outlet-id': ID.outletA,
    });
    assert.equal(meB.status, 200, meB.text);
    assert.equal(meB.json.tenant.id, ID.tenantB);
    assert.ok(
      !meB.text.includes(ID.tenantA) && !meB.text.includes(ID.outletA),
      'data A bocor ke B',
    );

    // Refresh token klaim palsu (aid / tid / sid diubah dan ditandatangani kunci sama) → 401, sesi asli tetap aktif.
    await t.test(
      'refresh token klaim palsu (aid/tid/sid) bertanda tangan sah → 401 generik',
      async (st) => {
        if (needJwtKeys(st)) return;
        const [, refPay] = jwtParts(sA.refreshToken);
        for (const override of [{ aid: uuidv7() }, { tid: ID.tenantB }, { sid: uuidv7() }]) {
          const forged = mustSign(
            { ...refPay, ...override },
            { exp: Math.floor(Date.now() / 1000) + 3600 },
          );
          is401Generic(await trackedRefresh(forged));
        }
      },
    );
    // Access token backoffice kedaluwarsa, sub/tid silang (Dewi di tid A), atau bertipe `typ` tambahan → 401 di /bo/me.
    await t.test(
      'access token backoffice kedaluwarsa / sub silang / typ lain bertanda tangan sah → 401 di /bo/me',
      async (st) => {
        if (needJwtKeys(st)) return;
        const [, accPay] = jwtParts(sA.accessToken);
        const nowS = Math.floor(Date.now() / 1000);
        for (const badTok of [
          mustSign(accPay, { iat: nowS - 1000, exp: nowS - 60 }),
          mustSign({ ...accPay, sub: ID.dewi, tid: ID.tenantA }, { exp: nowS + 900 }),
          mustSign({ ...accPay, typ: 'login_ticket' }, { exp: nowS + 900 }),
        ]) {
          assertApiError(await boMe(badTok), 401, 'UNAUTHENTICATED');
        }
      },
    );
    assert.equal(boSessionRow(sA.refreshToken)[0], 'active');

    // Logout sesi A tidak mencabut sesi B.
    assert.equal((await boLogout(sA.refreshToken)).status, 204);
    is401Generic(await trackedRefresh(sA.refreshToken));
    assert.equal((await trackedRefresh(sB.refreshToken)).status, 200);
  });

  test('RLS iam.auth_session (backoffice) & audit sentinel UUID nol sebagai role app; trigger & CHECK kolom akun', async (t) => {
    if (dbGuard(t)) return;
    if (!APP_DB) return t.skip('E2E_APP_DB_URL kosong');
    const accB = await createAccount([[ID.tenantB, ID.andi]], { tag: 'rls-b' });
    const sB = trackResponse({ json: await boSession(accB) }).json;
    const accA = await createAccount([[ID.tenantA, ID.rina]], { tag: 'rls-a' });
    const sA = trackResponse({ json: await boSession(accA) }).json;

    const ctxA = `select set_config('app.tenant_id', ${lit(ID.tenantA)}, true);`;
    const last = (rows) => rows.at(-1)?.[0];

    // 1) Konteks A tidak melihat / mengubah / menyisip sesi backoffice B.
    assert.equal(
      last(
        q(
          `begin; ${ctxA} select count(*) from iam.auth_session where refresh_token_hash = ${lit(sha256(sB.refreshToken))}; commit;`,
          APP_DB,
        ),
      ),
      '0',
    );
    q(
      `begin; ${ctxA} update iam.auth_session set status = 'revoked', revoked_at = now() where refresh_token_hash = ${lit(sha256(sB.refreshToken))}; commit;`,
      APP_DB,
    );
    assert.equal(
      boSessionRow(sB.refreshToken)[0],
      'active',
      'sesi backoffice B tidak tersentuh konteks A',
    );

    // 2) Trigger kolom akun tak berubah & CHECK backoffice tanpa device_id.
    assert.match(
      qErr(
        `begin; ${ctxA} update iam.auth_session set account_token_version = 99 where refresh_token_hash = ${lit(sha256(sA.refreshToken))}; commit;`,
        APP_DB,
      ) ?? '',
      /hanya kolom status yang boleh diubah/,
    );
    assert.match(
      qErr(
        `begin; ${ctxA} update iam.auth_session set account_id = ${lit(uuidv7())} where refresh_token_hash = ${lit(sha256(sA.refreshToken))}; commit;`,
        APP_DB,
      ) ?? '',
      /hanya kolom status yang boleh diubah/,
    );
    assert.match(
      qErr(
        `begin; ${ctxA} insert into iam.auth_session (id, tenant_id, user_id, device_id, kind, family_id, refresh_token_hash, expires_at, family_expires_at, account_id, account_token_version)
         values (${lit(uuidv7())}, ${lit(ID.tenantA)}, ${lit(ID.rina)}, '01a22ee6-b000-7000-8000-000000a1d001', 'backoffice', ${lit(uuidv7())}, ${lit('1'.repeat(64))}, now() + interval '1 hour', now() + interval '1 hour', ${lit(accA.id)}, 1); commit;`,
        APP_DB,
      ) ?? '',
      /auth_session_kind_account_ck/,
    );

    // 3) Audit sentinel UUID nol (`auth.password_locked`) tidak terbaca & tidak bisa disisipkan role `app` dalam 3 ejaan UUID nol.
    //    Audit sentinel dibuat di test ini sendiri (kunci akun 5× salah), tidak bergantung urutan test.
    const accLock = await createAccount([[ID.tenantA, ID.rina]], { tag: 'rls-lock' });
    setPlatformSetting('auth.password_max_attempts', 5);
    try {
      const wrong = randomPassword();
      for (let i = 0; i < 5; i++)
        assert.deepEqual((await trackedLogin(accLock.email, wrong)).json, LOGIN_FAILED);
    } finally {
      setPlatformSetting('auth.password_max_attempts', 10);
    }
    assert.equal(
      q1(
        `select count(*) from platform.audit_log where tenant_id = ${lit(ZERO_UUID)}
           and action = 'auth.password_locked' and entity_id = ${lit(accLock.id)}`,
      ),
      '1',
      'lockout di test ini harus menulis tepat 1 audit sentinel UUID nol',
    );
    for (const spelling of [ZERO_UUID, ZERO_UUID.toUpperCase(), `{${ZERO_UUID}}`]) {
      assert.equal(
        last(
          q(
            `begin; select set_config('app.tenant_id', ${lit(spelling)}, true);
             select count(*) from platform.audit_log where tenant_id = ${lit(ZERO_UUID)}; commit;`,
            APP_DB,
          ),
        ),
        '0',
        `app tidak boleh membaca audit sentinel dengan ejaan ${spelling}`,
      );
      assert.match(
        qErr(
          `begin; select set_config('app.tenant_id', ${lit(spelling)}, true);
           insert into platform.audit_log (id, tenant_id, action, result, entity_type, entity_id)
           values (${lit(uuidv7())}, ${lit(ZERO_UUID)}, 'auth.password_locked', 'ok', 'account', ${lit(accA.id)}); commit;`,
          APP_DB,
        ) ?? '',
        /row-level security/,
      );
    }
  });

  test('tanpa kebocoran token, tiket, email mentah, sandi, atau hash di tabel jejak & log API (log gagal login memakai HMAC)', async (t) => {
    if (dbGuard(t)) return;
    // State sendiri (tidak bergantung urutan test): login multi-brand (tiket), select-tenant (access + refresh),
    // rotasi refresh, dan login gagal sandi salah + email tak dikenal (sumber log HMAC). Set global juga memuat
    // token dari test lain sehingga cakupan audit kebocoran tetap seluas suite.
    const own = await createAccount(
      [
        [ID.tenantA, ID.rina],
        [ID.tenantB, ID.andi],
      ],
      { tag: 'leak' },
    );
    const ownUnknown = randomEmail('leak-unk');
    const ownWrong = randomPassword();
    for (const s of [own.email, own.password, ownUnknown, ownWrong]) sensitiveAuth.add(s);
    const lOwn = await trackedLogin(own.email, own.password);
    assert.equal(lOwn.status, 200, lOwn.text);
    const sOwn = await trackedSelect(lOwn.json.tenants[0].loginTicket);
    assert.equal(sOwn.status, 200, sOwn.text);
    assert.equal((await trackedRefresh(sOwn.json.refreshToken)).status, 200);
    for (const [reason, email, pw] of [
      ['bad_password', own.email, ownWrong],
      ['unknown', ownUnknown, own.password],
    ]) {
      assert.deepEqual((await trackedLogin(email, pw)).json, LOGIN_FAILED);
      failedProbes.push({ reason, email });
    }
    for (const tok of [
      lOwn.json.tenants[0].loginTicket,
      sOwn.json.accessToken,
      sOwn.json.refreshToken,
    ])
      assert.ok(issuedTokens.has(tok), 'token milik test ini harus ikut diaudit');
    const tokenNeedles = [...issuedTokens].flatMap((tok) =>
      tok.split('.').length === 3 ? [tok, tok.split('.')[2], sha256(tok)] : [tok, sha256(tok)],
    );
    const dump = ['platform.audit_log', 'platform.outbox_event', 'platform.idempotency_record']
      .map((tbl) => q1(`select coalesce(string_agg(t::text, ''), '') from ${tbl} t`) ?? '')
      .join('\n');
    for (const n of tokenNeedles)
      assert.ok(!dump.includes(n), 'token/tiket/hash bocor ke tabel jejak');
    for (const s of sensitiveAuth)
      assert.ok(!dump.includes(s), 'email/sandi mentah bocor ke tabel jejak');

    const logPath = process.env.E2E_API_LOG;
    if (!logPath) return t.skip('E2E_API_LOG kosong — log API tidak diperiksa');
    const log = readFileSync(logPath, 'utf8');
    assert.ok(log.includes('auth.login_failed'), 'log API harus memuat event auth.login_failed');
    for (const n of tokenNeedles) assert.ok(!log.includes(n), 'token/tiket/hash muncul di log API');
    for (const s of sensitiveAuth)
      assert.ok(!log.includes(s), 'email/sandi mentah muncul di log API');
    assert.ok(!log.includes('$argon2id$'), 'hash argon2id muncul di log API');

    await t.test(
      'log gagal login memuat emailHmac (HMAC-SHA256 kunci log) untuk setiap probe gagal',
      async (st) => {
        const hmacKey = process.env.E2E_LOGIN_LOG_HMAC_KEY;
        if (!hmacKey)
          return st.skip(
            'E2E_LOGIN_LOG_HMAC_KEY kosong (kunci log API uji) — emailHmac tidak bisa diverifikasi',
          );
        const keyBuf = Buffer.from(hmacKey, 'base64');
        for (const { email, reason } of failedProbes) {
          const expected = createHmac('sha256', keyBuf).update(email).digest('hex');
          assert.ok(log.includes(expected), `emailHmac tidak ditemukan di log API untuk ${reason}`);
        }
      },
    );
  });
});
