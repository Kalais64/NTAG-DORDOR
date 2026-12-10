// PLATFORM-005 · refresh token berotasi dari luar (API BERJALAN, jam asli): pakai ulang setelah tenggang, tenggang dua kali,
// refresh paralel, token antar perangkat/tenant, perangkat dicabut/pending, logout lalu refresh, enumerasi (respons
// seragam), manipulasi body, IDOR/RLS `iam.auth_session` (role app), token mentah tidak muncul di log/audit/outbox.
// Env: `./lib/e1-client.mjs` + `./lib/pg-admin.mjs` (E2E_DB_URL, E2E_APP_DB_URL, E2E_PSQL) + opsional E2E_API_LOG
// (file stdout/stderr API uji). Setelan tenggang = default 30 dtk (test pakai ulang menunggu 31 dtk jam asli).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';

import { ID, PIN, T, call, guard, jwtParts, pinLogin, setupApiProbe } from './lib/e1-client.mjs';
import { APP_DB, DB, holdLock, lit, q, q1, qErr, sha256, waitAppBlocked } from './lib/pg-admin.mjs';

setupApiProbe(['kota', 'sinar']);

const GENERIC_401 = { code: 'UNAUTHENTICATED', message: 'Sesi tidak sah atau kedaluwarsa' };
const DEV = {
  kotaK2: '01a22ee6-b000-7000-8000-000000a1d002',
};
const issued = new Set(); // semua token yang diterbitkan selama file ini (cek kebocoran di akhir)
const keep = (r) => {
  if (r.json?.refreshToken) issued.add(r.json.refreshToken);
  if (r.json?.accessToken) issued.add(r.json.accessToken);
  return r;
};
const login = async (device, userId, pin) => {
  const r = keep(await pinLogin(device, userId, pin));
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const refresh = async (device, refreshToken) =>
  keep(await call('POST', '/auth/refresh', { auth: `Device ${device}`, body: { refreshToken } }));
const logout = (device, refreshToken) =>
  call('POST', '/auth/logout', { auth: `Device ${device}`, body: { refreshToken } });
const dbGuard = (t, ...tokens) => {
  if (guard(t, ...tokens)) return true;
  if (!DB) return (t.skip('E2E_DB_URL kosong'), true);
  return false;
};
const row = (token) =>
  q(
    `select status, grace_used, family_id from iam.auth_session where refresh_token_hash = ${lit(sha256(token))}`,
  )[0];
const family = (token) =>
  q(
    `select status from iam.auth_session where family_id = (select family_id from iam.auth_session
       where refresh_token_hash = ${lit(sha256(token))}) order by created_at`,
  ).map((r) => r[0]);
const reuseAudits = (token) =>
  q(
    `select actor_user_id, actor_device_id, entity_id from platform.audit_log where action = 'auth.refresh_reuse'
       and after->>'familyId' = ${lit(row(token)[2])}`,
  );
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const is401 = (r) => {
  // Isi respons 200 (berisi token) tidak dicetak ke keluaran test.
  assert.equal(r.status, 401, r.status === 200 ? 'token masih diterima (HTTP 200)' : r.text);
  assert.deepEqual(r.json, GENERIC_401, 'penolakan sesi seragam');
};

after(() => {
  if (DB)
    q(
      `update device.device set status = 'active', revoked_at = null where id = ${lit(DEV.kotaK2)}`,
    );
});

describe('PLATFORM-005 · rotasi & pakai ulang (jam asli)', () => {
  test('rotasi: klaim access token dari perangkat, respons no-store tanpa id sesi, DB hanya hash', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const s = await login(T.kota, ID.sari, PIN.sari);
    const r = await refresh(T.kota, s.refreshToken);
    assert.equal(r.status, 200, r.text);
    assert.match(r.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(Object.keys(r.json).sort(), [
      'accessToken',
      'expiresIn',
      'refreshExpiresAt',
      'refreshToken',
    ]);
    const [, claims] = jwtParts(r.json.accessToken);
    const [, dev] = jwtParts(T.kota);
    assert.equal(claims.sub, ID.sari);
    assert.deepEqual([claims.tid, claims.oid, claims.did], [dev.tid, dev.oid, dev.did]);
    assert.equal(claims.exp - claims.iat, 900);
    assert.equal(
      (await call('GET', '/pos/catalog', { auth: `Bearer ${r.json.accessToken}` })).status,
      200,
    );
    // Refresh token bukan Bearer; access token bukan refresh token.
    is401(await call('GET', '/pos/catalog', { auth: `Bearer ${r.json.refreshToken}` }));
    // Access token sebagai refreshToken → 401 generik (seragam dengan penolakan sesi lain; putusan supervisor atas
    // QA-I005-01 opsi A, setelah RefreshRequestSchema menerima JWT refresh backoffice) dan TIDAK mengubah baris sesi.
    const sessionRows = () => [
      q1('select count(*) from iam.auth_session'),
      ...q(
        `select t::text from iam.auth_session t where family_id = ${lit(row(r.json.refreshToken)[2])} order by id`,
      ).map((x) => x[0]),
    ];
    const rowsBefore = sessionRows();
    is401(await refresh(T.kota, r.json.accessToken));
    assert.deepEqual(
      sessionRows(),
      rowsBefore,
      'access token sebagai refresh tidak boleh mengubah sesi',
    );
    assert.equal(
      q1(
        `select count(*) from iam.auth_session where refresh_token_hash in (${lit(s.refreshToken)}, ${lit(r.json.refreshToken)})`,
      ),
      '0',
    );
    assert.deepEqual(row(s.refreshToken).slice(0, 2), ['rotated', 'f']);
    assert.deepEqual(row(r.json.refreshToken).slice(0, 2), ['active', 'f']);
  });

  test('tenggang dipakai dua kali (<30 dtk) → 401, seluruh family revoked, 1 audit (aktor perangkat, entitas user)', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const r1 = (await login(T.kota, ID.sari, PIN.sari)).refreshToken;
    const r2 = await refresh(T.kota, r1);
    const r3 = await refresh(T.kota, r1); // kirim ulang jaringan → token saudara
    assert.deepEqual([r2.status, r3.status], [200, 200]);
    assert.notEqual(r2.json.refreshToken, r3.json.refreshToken);
    is401(await refresh(T.kota, r1));
    assert.deepEqual([...new Set(family(r1))], ['revoked']);
    is401(await refresh(T.kota, r2.json.refreshToken));
    is401(await refresh(T.kota, r3.json.refreshToken));
    const audits = reuseAudits(r1);
    assert.equal(audits.length, 1);
    assert.deepEqual(audits[0], ['', '01a22ee6-b000-7000-8000-000000a1d001', ID.sari]);
  });

  test('pakai ulang setelah tenggang 30 dtk (jam asli, tunggu 31 dtk) → 401, family revoked, token baru ikut mati', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const r1 = (await login(T.kota, ID.sari, PIN.sari)).refreshToken;
    const r2 = await refresh(T.kota, r1);
    assert.equal(r2.status, 200, r2.text);
    await sleep(31_000);
    is401(await refresh(T.kota, r1));
    assert.deepEqual([...new Set(family(r1))], ['revoked']);
    is401(await refresh(T.kota, r2.json.refreshToken));
    assert.equal(reuseAudits(r1).length, 1);
  });

  test('5 refresh paralel dengan token aktif yang sama → tepat 1 rotasi + 1 tenggang (200), 3× 401, family dicabut, 1 audit', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const r1 = (await login(T.kota, ID.sari, PIN.sari)).refreshToken;
    const res = await Promise.all(Array.from({ length: 5 }, () => refresh(T.kota, r1)));
    const codes = res.map((r) => r.status).sort();
    assert.deepEqual(codes, [200, 200, 401, 401, 401]);
    for (const r of res.filter((x) => x.status === 401)) assert.deepEqual(r.json, GENERIC_401);
    assert.deepEqual([...new Set(family(r1))], ['revoked']);
    assert.equal(reuseAudits(r1).length, 1, 'audit tepat sekali walau paralel');
    for (const r of res.filter((x) => x.status === 200))
      is401(await refresh(T.kota, r.json.refreshToken));
  });
});

describe('PLATFORM-005 · pengikatan perangkat & isolasi tenant', () => {
  test('token Sari (K1) dari K2 / outlet KMG / tenant SINAR → 401 seragam, token tidak terpakai; logout lintas perangkat/tenant tanpa efek', async (t) => {
    if (dbGuard(t, 'kota', 'kotaK2', 'kotaKmg', 'sinar')) return;
    const r1 = (await login(T.kota, ID.sari, PIN.sari)).refreshToken;
    for (const dev of [T.kotaK2, T.kotaKmg, T.sinar]) {
      is401(await refresh(dev, r1));
      assert.equal((await logout(dev, r1)).status, 204);
    }
    assert.deepEqual(
      row(r1).slice(0, 2),
      ['active', 'f'],
      'tidak berubah oleh perangkat/tenant lain',
    );
    // Arah sebaliknya: token Dewi (SINAR) di perangkat KOTA.
    const d1 = (await login(T.sinar, ID.dewi, PIN.dewi)).refreshToken;
    is401(await refresh(T.kota, d1));
    assert.equal((await logout(T.kota, d1)).status, 204);
    assert.deepEqual(row(d1).slice(0, 2), ['active', 'f']);
    // Pemilik sah tetap bisa memakai keduanya.
    assert.equal((await refresh(T.kota, r1)).status, 200);
    assert.equal((await refresh(T.sinar, d1)).status, 200);
  });

  test('perangkat dicabut (K9 seed; K2 dicabut setelah login) → DEVICE_REVOKED, token tidak terpakai; perangkat pending → DEVICE_INVALID', async (t) => {
    if (dbGuard(t, 'kotaK2', 'sinar', 'sinarK9')) return;
    const d1 = (await login(T.sinar, ID.dewi, PIN.dewi)).refreshToken;
    const k9 = await refresh(T.sinarK9, d1);
    assert.equal(k9.status, 401, k9.text);
    assert.equal(k9.json.code, 'DEVICE_REVOKED');
    assert.deepEqual(row(d1).slice(0, 2), ['active', 'f']);

    const s = (await login(T.kotaK2, ID.sari, PIN.sari)).refreshToken;
    try {
      q(
        `update device.device set status = 'revoked', revoked_at = now() where id = ${lit(DEV.kotaK2)}`,
      );
      const rv = await refresh(T.kotaK2, s);
      assert.equal(rv.status, 401, rv.text);
      assert.equal(rv.json.code, 'DEVICE_REVOKED');
      assert.equal((await logout(T.kotaK2, s)).status, 401, 'logout juga butuh perangkat sah');
      q(
        `update device.device set status = 'pending', revoked_at = null where id = ${lit(DEV.kotaK2)}`,
      );
      const pd = await refresh(T.kotaK2, s);
      assert.equal(pd.status, 401, pd.text);
      assert.equal(pd.json.code, 'DEVICE_INVALID');
      assert.deepEqual(
        row(s).slice(0, 2),
        ['active', 'f'],
        'token tidak dikonsumsi saat perangkat ditolak',
      );
    } finally {
      q(
        `update device.device set status = 'active', revoked_at = null where id = ${lit(DEV.kotaK2)}`,
      );
    }
  });

  test('IDOR/RLS iam.auth_session sebagai role app: tanpa konteks 0 baris; konteks A tidak melihat/mengubah/menyisip baris B; DELETE ditolak', async (t) => {
    if (dbGuard(t, 'sinar')) return;
    if (!APP_DB) return t.skip('E2E_APP_DB_URL kosong');
    await login(T.sinar, ID.dewi, PIN.dewi); // pastikan ada baris B
    const bRows = q1(`select count(*) from iam.auth_session where tenant_id = ${lit(ID.tenantB)}`);
    assert.ok(Number(bRows) > 0);
    const ctxA = `select set_config('app.tenant_id', ${lit(ID.tenantA)}, true);`;
    const last = (rows) => rows.at(-1)?.[0];
    assert.equal(
      q1('select count(*) from iam.auth_session', APP_DB),
      '0',
      'tanpa konteks gagal-tertutup',
    );
    assert.equal(
      last(
        q(
          `begin; ${ctxA} select count(*) from iam.auth_session where tenant_id = ${lit(ID.tenantB)}; commit;`,
          APP_DB,
        ),
      ),
      '0',
    );
    q(
      `begin; ${ctxA} update iam.auth_session set status = 'revoked', revoked_at = now() where tenant_id = ${lit(ID.tenantB)}; commit;`,
      APP_DB,
    );
    assert.equal(
      q1(
        `select count(*) from iam.auth_session where tenant_id = ${lit(ID.tenantB)} and revoked_at is null and status <> 'revoked'`,
      ) !== '0',
      true,
      'baris B tidak dicabut dari konteks A',
    );
    assert.match(
      qErr(`begin; ${ctxA} delete from iam.auth_session; commit;`, APP_DB) ?? '',
      /permission denied/,
    );
    assert.match(
      qErr(
        `begin; ${ctxA} insert into iam.auth_session (id, tenant_id, user_id, device_id, kind, family_id, refresh_token_hash, expires_at, family_expires_at)
         values (gen_random_uuid(), ${lit(ID.tenantB)}, ${lit(ID.dewi)}, '01a22ee6-b000-7000-8000-000000b1d001', 'pos_pin', gen_random_uuid(), ${lit('0'.repeat(64))}, now() + interval '1 hour', now() + interval '1 hour'); commit;`,
        APP_DB,
      ) ?? '',
      /row-level security/,
    );
    assert.equal(
      q1(`select count(*) from iam.auth_session where tenant_id = ${lit(ID.tenantB)}`),
      bRows,
    );
  });
});

describe('PLATFORM-005 · balapan pencabutan family vs rotasi (QA-P005-01)', () => {
  // Regresi QA-P005-01 (ditutup PR #48, 438dfc0: refresh/logout diserialkan per family). Kelas bug: rotasi yang sedang
  // berjalan menyisipkan token baru; UPDATE pencabutan family (READ COMMITTED) memakai snapshot awal statement, jadi
  // baris yang ter-commit sesudahnya lolos dari pencabutan. Request dibekukan deterministik lewat kunci baris dari
  // koneksi uji, lalu urutan antrean: rotasi dulu, pencabutan kedua.
  async function raceRevoke(t, revokeCall) {
    const r1 = (await login(T.kota, ID.sari, PIN.sari)).refreshToken;
    const lock = await holdLock(
      `select 1 from iam.auth_session where refresh_token_hash = ${lit(sha256(r1))} for update`,
    );
    let rot;
    let rev;
    try {
      rot = refresh(T.kota, r1);
      await waitAppBlocked(1);
      rev = revokeCall(r1);
      await waitAppBlocked(2);
    } finally {
      await lock.release();
    }
    const [a, b] = await Promise.all([rot, rev]);
    t.diagnostic(`rotasi HTTP ${String(a.status)}, pencabutan HTTP ${String(b.status)}`);
    return { r1, rotated: a };
  }

  test('logout (Kunci) bersamaan dengan refresh → setelah 204, TIDAK ADA token family yang masih bisa dipakai', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const { r1, rotated } = await raceRevoke(t, (tok) => logout(T.kota, tok));
    assert.equal(rotated.status, 200, rotated.text);
    assert.deepEqual(
      family(r1),
      ['revoked', 'revoked'],
      'semua baris family revoked setelah logout',
    );
    is401(await refresh(T.kota, rotated.json.refreshToken));
  });

  test('pakai ulang terdeteksi bersamaan dengan rotasi → family dicabut termasuk token yang baru terbit', async (t) => {
    if (dbGuard(t, 'kota')) return;
    // Siapkan family dengan token `rotated` yang tenggangnya sudah dipakai: pemakaian berikutnya = pakai ulang.
    const s1 = (await login(T.kota, ID.sari, PIN.sari)).refreshToken;
    const s2 = await refresh(T.kota, s1);
    await refresh(T.kota, s1); // tenggang terpakai (token saudara)
    const lock = await holdLock(
      `select 1 from iam.auth_session where refresh_token_hash = ${lit(sha256(s2.json.refreshToken))} for update`,
    );
    let rot;
    let reuse;
    try {
      rot = refresh(T.kota, s2.json.refreshToken); // rotasi sah S2 → S4 (tertahan)
      await waitAppBlocked(1);
      reuse = refresh(T.kota, s1); // pakai ulang S1 → cabut family (tertahan di baris S2)
      await waitAppBlocked(2);
    } finally {
      await lock.release();
    }
    const [a, b] = await Promise.all([rot, reuse]);
    t.diagnostic(`rotasi HTTP ${String(a.status)}, pakai ulang HTTP ${String(b.status)}`);
    assert.equal(b.status, 401, b.text);
    if (a.status === 200) is401(await refresh(T.kota, a.json.refreshToken));
    assert.deepEqual([...new Set(family(s1))], ['revoked']);
  });
});

describe('PLATFORM-005 · logout, enumerasi, input', () => {
  test('logout → refresh 401; logout idempoten (204 ×2, token tak dikenal 204); Bearer ditolak', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const s = await login(T.kota, ID.sari, PIN.sari);
    const r2 = await refresh(T.kota, s.refreshToken);
    assert.equal((await logout(T.kota, r2.json.refreshToken)).status, 204);
    assert.deepEqual([...new Set(family(s.refreshToken))], ['revoked']);
    is401(await refresh(T.kota, r2.json.refreshToken));
    is401(await refresh(T.kota, s.refreshToken)); // token lama setelah logout: tolak, tanpa audit pakai ulang
    assert.equal(reuseAudits(s.refreshToken).length, 0);
    assert.equal((await logout(T.kota, r2.json.refreshToken)).status, 204);
    assert.equal((await logout(T.kota, 'A'.repeat(43))).status, 204);
    const bearerLogout = await call('POST', '/auth/logout', {
      auth: `Bearer ${s.accessToken}`,
      body: { refreshToken: r2.json.refreshToken },
    });
    assert.equal(bearerLogout.status, 401, bearerLogout.text);
  });

  test('enumerasi: tak dikenal / dicabut / pakai ulang / perangkat lain / tenant lain → status, body, header identik', async (t) => {
    if (dbGuard(t, 'kota', 'kotaK2', 'sinar')) return;
    const a = (await login(T.kota, ID.sari, PIN.sari)).refreshToken;
    await logout(T.kota, a);
    const b = (await login(T.kota, ID.sari, PIN.sari)).refreshToken;
    await refresh(T.kota, b);
    await refresh(T.kota, b);
    const c = (await login(T.kota, ID.sari, PIN.sari)).refreshToken;
    const d = (await login(T.sinar, ID.dewi, PIN.dewi)).refreshToken;
    const probes = [
      await refresh(T.kota, 'B'.repeat(43)), // tak dikenal
      await refresh(T.kota, a), // dicabut (logout)
      await refresh(T.kota, b), // pakai ulang
      await refresh(T.kotaK2, c), // perangkat lain
      await refresh(T.kota, d), // tenant lain
    ];
    const shape = (r) => ({
      status: r.status,
      body: r.text,
      headers: [...r.headers.keys()].filter((k) => !['date', 'x-request-id'].includes(k)).sort(),
    });
    const first = shape(probes[0]);
    for (const p of probes) assert.deepEqual(shape(p), first);
    assert.deepEqual(probes[0].json, GENERIC_401);
  });

  test('body strict: tenantId/outletId/userId/deviceId tambahan → 400; header tenant palsu diabaikan; format token salah → 400', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const s = (await login(T.kota, ID.sari, PIN.sari)).refreshToken;
    for (const extra of [
      { tenantId: ID.tenantB },
      { outletId: ID.outletB },
      { userId: ID.rina },
      { deviceId: '01a22ee6-b000-7000-8000-000000b1d001' },
    ]) {
      const r = await call('POST', '/auth/refresh', {
        auth: `Device ${T.kota}`,
        body: { refreshToken: s, ...extra },
      });
      assert.equal(r.status, 400, r.text);
    }
    for (const bad of [
      '',
      'x'.repeat(42),
      'x'.repeat(44),
      `${'A'.repeat(42)}=`,
      "' or 1=1 --",
      7,
      null,
    ])
      assert.equal(
        (
          await call('POST', '/auth/refresh', {
            auth: `Device ${T.kota}`,
            body: { refreshToken: bad },
          })
        ).status,
        400,
      );
    assert.deepEqual(row(s).slice(0, 2), ['active', 'f'], 'body ditolak tidak mengonsumsi token');
    const spoof = keep(
      await call('POST', '/auth/refresh', {
        auth: `Device ${T.kota}`,
        body: { refreshToken: s },
        headers: { 'x-tenant-id': ID.tenantB, 'x-outlet-id': ID.outletB },
      }),
    );
    assert.equal(spoof.status, 200, spoof.text);
    assert.equal(jwtParts(spoof.json.accessToken)[1].tid, ID.tenantA);
  });

  test('token mentah & hash-nya tidak muncul di log API, audit_log, outbox, idempotency_record', async (t) => {
    if (dbGuard(t, 'kota')) return;
    assert.ok(issued.size > 0, 'test sebelumnya menerbitkan token');
    const needles = [...issued].flatMap((tok) =>
      tok.split('.').length === 3 ? [tok.split('.')[2]] : [tok, sha256(tok)],
    );
    const dump = ['platform.audit_log', 'platform.outbox_event', 'platform.idempotency_record']
      .map((tbl) => q1(`select coalesce(string_agg(t::text, ''), '') from ${tbl} t`) ?? '')
      .join('\n');
    for (const n of needles) assert.ok(!dump.includes(n), 'token/hash tersimpan di tabel jejak');
    const logPath = process.env.E2E_API_LOG;
    if (!logPath) return t.skip('E2E_API_LOG kosong — log API tidak diperiksa');
    const log = readFileSync(logPath, 'utf8');
    assert.ok(log.includes('refresh ditolak'), 'log API yang benar (berisi penolakan refresh)');
    for (const n of needles) assert.ok(!log.includes(n), 'token/hash muncul di log API');
  });
});
