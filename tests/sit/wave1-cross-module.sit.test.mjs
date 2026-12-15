// SIT-01 · Regresi lintas modul gelombang 1 terhadap API NYATA:
//   - BP-01: login backoffice + ganti sandi wajib multi-tenant (422 rantai tiket → pilih tenant) + ganti sandi sukarela
//     + cabut sesi lain.
//   - BP-01 → BP-03/BP-04: setelan outlet (pajak/SC non-default include+SC+pembulatan, SSE TaxSettingsChanged,
//     imutabilitas order lama; shift-settings → kas awal default POS; profil outlet → nama/zona waktu POS & /bo/me;
//     metode bayar).
//   - BP-01 → BP-03/BP-04: kelola staf BE (CORE_IAM-007) → staf tanpa PIN belum tampil di POS, set PIN → tampil &
//     login PIN + order tunai, reset PIN saat terkunci 423 → langsung login, pindah outlet / nonaktifkan → 401 instan.
//   - BP-01/BP-02/BP-04: seed demo (`db:seed:demo`) pagar produksi/tenant non-demo + katalog 26 produk/78 varian,
//     order tunai angka uang exact, 403 barista, & isolasi tenant DEMO ↔ KOTA/SINAR.
// Env & skip dinamis: `../security/lib/e1-client.mjs`, `bo-fixture.mjs`, `pg-admin.mjs`. Tanpa literal rahasia.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  boLogin,
  boMe,
  boRefresh,
  boSession,
  createAccount,
  randomPassword,
  selectTenant,
} from '../security/lib/bo-fixture.mjs';
import {
  API,
  ID,
  PIN,
  T,
  assertApiError,
  bearer,
  call,
  cartA,
  ensureShift,
  guard,
  order,
  pinLogin,
  setupApiProbe,
} from '../security/lib/e1-client.mjs';
import { DB, lit, q, q1 } from '../security/lib/pg-admin.mjs';

setupApiProbe(['kota', 'kotaKmg', 'sinar']);

const DEMO_TOKEN = process.env.E2E_DEVICE_TOKEN_DEMO;
const needDb = (t) =>
  DB ? false : (t.skip('E2E_DB_URL kosong — fixture backoffice dilewati'), true);

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEMO_CLI = fileURLToPath(new URL('../../apps/api/dist/seed/demo-cli.js', import.meta.url));
/** Tabel ber-`tenant_id` yang ditulis seed demo — dipakai bukti "pagar tidak menulis apa pun". */
const SEED_TOUCHED_TABLES = [
  'iam.outlet',
  'iam.user',
  'iam.role',
  'iam.user_outlet_role',
  'catalog.category',
  'catalog.product',
  'catalog.variant',
  'catalog.modifier_group',
  'catalog.modifier_option',
  'catalog.product_modifier_group',
  'device.device',
  'pos.outlet_payment_method',
  'pos.outlet_tax_settings',
  'shift.outlet_shift_settings',
];
const runDemoCli = (args, env) =>
  spawnSync(process.execPath, [DEMO_CLI, ...args], { cwd: REPO_ROOT, env, encoding: 'utf8' });
/** Pagar harus menolak dengan pesan pagar sebenarnya — bukan gagal karena modul/env/DB salah. */
function assertGuardRejected(r, expected, msg) {
  assert.equal(r.error, undefined, `${msg}: proses gagal dijalankan: ${r.error?.message}`);
  assert.ok(
    r.status !== 0 && r.status !== null,
    `${msg} (status ${String(r.status)}): ${r.stdout}`,
  );
  assert.doesNotMatch(
    r.stderr,
    /MODULE_NOT_FOUND|Cannot find module|ERR_MODULE_NOT_FOUND/,
    `${msg}: ${r.stderr}`,
  );
  assert.match(r.stderr, expected, `${msg}: stderr tidak memuat pesan pagar: ${r.stderr}`);
  assert.doesNotMatch(r.stdout, /seed DEMO selesai/, `${msg}: seed malah selesai: ${r.stdout}`);
}

describe('SIT-01 · BP-01 Backoffice auth (ganti sandi wajib multi-tenant → pilih tenant → sukarela)', () => {
  test('must_change_password + 2 brand: 422 identitas + rantai tiket → select_tenant SINAR → sukarela cabut sesi lain', async (t) => {
    if (guard(t, 'kota', 'sinar') || needDb(t)) return;
    const acc = await createAccount(
      [
        [ID.tenantA, ID.rina],
        [ID.tenantB, ID.andi],
      ],
      { must: true, tag: 'sit01-multi' },
    );

    const first = await boLogin(acc.email, acc.password);
    assertApiError(first, 403, 'PASSWORD_CHANGE_REQUIRED');
    const ticket1 = first.json.details?.changeTicket;
    assert.equal(typeof ticket1, 'string');

    // Ditolak karena memuat nama brand KOTA Coffee, tetap mengembalikan tiket pengganti.
    const bad = await call('POST', '/auth/password/change', {
      body: {
        changeTicket: ticket1,
        currentPassword: acc.password,
        newPassword: 'kotacoffee123456',
      },
    });
    assertApiError(bad, 422, 'PASSWORD_POLICY');
    assert.ok(bad.json.details?.reasons?.includes('contains_identity'), bad.text);
    const ticket2 = bad.json.details?.changeTicket;
    assert.equal(typeof ticket2, 'string');
    assert.notEqual(ticket2, ticket1);

    // Pakai tiket pengganti dengan frasa sah → next = select_tenant (2 brand).
    const pass2 = `kopi arabika nusantara ${randomPassword().slice(0, 8)}`;
    const changed = await call('POST', '/auth/password/change', {
      body: { changeTicket: ticket2, currentPassword: acc.password, newPassword: pass2 },
    });
    assert.equal(changed.status, 200, changed.text);
    assert.equal(changed.json.next, 'select_tenant');
    const sinarChoice = changed.json.tenants.find((x) => x.tenantId === ID.tenantB);
    assert.ok(sinarChoice, changed.text);

    const sess1 = await selectTenant(sinarChoice.loginTicket);
    assert.equal(sess1.status, 200, sess1.text);
    const me = await boMe(sess1.json.accessToken);
    assert.equal(me.status, 200, me.text);
    assert.equal(me.json.tenant.id, ID.tenantB);
    assert.deepEqual(
      me.json.outlets.map((o) => o.code),
      ['SNP'],
    );
    assert.equal(me.json.outlets[0].name, 'Pettarani');

    // Buka sesi kedua di brand yang sama, lalu ganti sandi sukarela di sesi pertama → sesi kedua tercabut.
    const login2 = await boLogin(acc.email, pass2);
    assert.equal(login2.status, 200, login2.text);
    const s2Choice = login2.json.tenants.find((x) => x.tenantId === ID.tenantB);
    const sess2 = await selectTenant(s2Choice.loginTicket);
    assert.equal(sess2.status, 200, sess2.text);

    const pass3 = `kopi tubruk makassar ${randomPassword().slice(0, 8)}`;
    const vol = await call('POST', '/auth/password/change', {
      auth: `Bearer ${sess1.json.accessToken}`,
      body: { currentPassword: pass2, newPassword: pass3 },
    });
    assert.equal(vol.status, 200, vol.text);
    assert.equal(vol.json.next, 'session');

    // Sesi baru tetap hidup; sesi kedua ditolak 401 saat refresh.
    assert.equal((await boMe(vol.json.accessToken)).status, 200);
    assertApiError(await boRefresh(sess2.json.refreshToken), 401, 'UNAUTHENTICATED');
  });
});

describe('SIT-01 · BP-01 → BP-03/BP-04 Setelan outlet → efek ke POS & SSE', () => {
  test('pajak/SC non-default (include + SC 6% + bulatkan 500) → SSE TaxSettingsChanged, POS total baru exact, order lama imutabel', async (t) => {
    if (guard(t, 'kotaKmg') || needDb(t)) return;
    const ownerAcc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'sit01-tax' });
    const boAuth = `Bearer ${(await boSession(ownerAcc)).accessToken}`;
    const posAuth = await bearer(T.kotaKmg, ID.rina, PIN.rina);
    await ensureShift(posAuth);

    const origTax = await call('GET', `/outlets/${ID.outletAKmg}/tax-settings`, { auth: boAuth });
    assert.equal(origTax.status, 200, origTax.text);
    let latestVersion = origTax.json.version;

    // Order sebelum perubahan di KMG (default: PB1 10% excl, SC 0 → C-1 = Rp77.000).
    const beforeOrder = await order(posAuth, cartA(77000));
    assert.equal(beforeOrder.status, 201, beforeOrder.text);
    assert.equal(beforeOrder.json.order.totals.grandTotal, 77000);

    // Buka stream SSE KMG sebelum mengubah setelan pajak.
    const ac = new AbortController();
    const sseRes = await fetch(`${API}/outlets/${ID.outletAKmg}/stream`, {
      headers: { authorization: posAuth, accept: 'text/event-stream' },
      signal: ac.signal,
    });
    assert.equal(sseRes.status, 200);
    let sseBuf = '';
    const reader = sseRes.body.getReader();
    const dec = new TextDecoder();
    const readLoop = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          sseBuf += dec.decode(value, { stream: true });
          if (sseBuf.includes('event: TaxSettingsChanged')) ac.abort();
        }
      } catch {
        // dibatalkan setelah event diterima atau timeout
      }
    })();

    try {
      const nonDefault = {
        priceIncludesTax: true,
        taxBp: 1000,
        scBp: 600,
        scBase: 'before_discount',
        taxOnServiceCharge: true,
        cashRoundingMode: 'down',
        cashRoundingUnit: 500,
      };
      const put = await call('PUT', `/outlets/${ID.outletAKmg}/tax-settings`, {
        auth: boAuth,
        body: { version: latestVersion, settings: nonDefault },
      });
      assert.equal(put.status, 200, put.text);
      latestVersion = put.json.version;

      // Tunggu event SSE TaxSettingsChanged dari relay outbox (maks 4 dtk).
      const timer = setTimeout(() => ac.abort(), 4000);
      await readLoop;
      clearTimeout(timer);
      assert.match(
        sseBuf,
        /event: TaxSettingsChanged/,
        `SSE tidak mengirim TaxSettingsChanged: ${sseBuf}`,
      );
      assert.ok(sseBuf.includes(ID.outletAKmg), sseBuf);

      // POS /pos/catalog langsung mengembalikan setelan pajak versi baru.
      const cat = await call('GET', '/pos/catalog', { auth: posAuth });
      assert.equal(cat.status, 200, cat.text);
      assert.equal(cat.json.taxSettings.priceIncludesTax, true);
      assert.equal(cat.json.taxSettings.scBp, 600);
      assert.equal(cat.json.taxSettings.cashRoundingMode, 'down');
      assert.equal(cat.json.taxSettings.cashRoundingUnit, 500);

      // Order baru memakai setelan non-default:
      // Cart A 70.000 (include 10% → DPP 63.636, PB1 menu 6.364), SC 6% atas DPP = 3.818,
      // PB1 atas SC = 382, total PB1 = 6.746, subtotal+SC+PB1_SC = 74.200, bulatkan 500 ke bawah = -200 → 74.000.
      const afterOrder = await order(posAuth, cartA(80000));
      assert.equal(afterOrder.status, 201, afterOrder.text);
      const t2 = afterOrder.json.order.totals;
      assert.equal(t2.gross, 70000);
      assert.equal(t2.serviceCharge, 3818);
      assert.equal(t2.tax, 6746);
      assert.equal(t2.rounding, -200);
      assert.equal(t2.grandTotal, 74000);
      assert.equal(afterOrder.json.order.payment.change, 6000);

      // Order sebelum perubahan tetap 77.000 di DB (imutabel).
      const oldTotal = Number(
        q1(`select grand_total from pos."order" where id = ${lit(beforeOrder.json.order.id)}`),
      );
      assert.equal(oldTotal, 77000);
    } finally {
      ac.abort();
      await call('PUT', `/outlets/${ID.outletAKmg}/tax-settings`, {
        auth: boAuth,
        body: { version: latestVersion, settings: origTax.json.settings },
      });
    }
  });

  test('shift-settings & profil outlet (BE) → langsung tercermin di POS /shifts/current, /pos/staff, & /bo/me', async (t) => {
    if (guard(t, 'kotaKmg') || needDb(t)) return;
    const ownerAcc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'sit01-prof' });
    const boAuth = `Bearer ${(await boSession(ownerAcc)).accessToken}`;
    const posAuth = await bearer(T.kotaKmg, ID.rina, PIN.rina);

    const origShift = await call('GET', `/outlets/${ID.outletAKmg}/shift-settings`, {
      auth: boAuth,
    });
    const origProf = await call('GET', `/outlets/${ID.outletAKmg}/profile`, { auth: boAuth });
    assert.equal(origShift.status, 200, origShift.text);
    assert.equal(origProf.status, 200, origProf.text);

    try {
      const putShift = await call('PUT', `/outlets/${ID.outletAKmg}/shift-settings`, {
        auth: boAuth,
        body: { ...origShift.json.settings, defaultOpeningFloat: 175000 },
      });
      assert.equal(putShift.status, 200, putShift.text);

      const curShift = await call('GET', '/shifts/current', { auth: posAuth });
      assert.equal(curShift.status, 200, curShift.text);
      assert.equal(curShift.json.defaultOpeningFloat, 175000);

      // Outlet aktif menolak perubahan zona waktu (409 OUTLET_NOT_IN_SETUP), tetapi mengizinkan ubah nama & struk.
      assertApiError(
        await call('PATCH', `/outlets/${ID.outletAKmg}/profile`, {
          auth: boAuth,
          body: { timezone: 'Asia/Makassar' },
        }),
        409,
        'OUTLET_NOT_IN_SETUP',
      );

      const patchProf = await call('PATCH', `/outlets/${ID.outletAKmg}/profile`, {
        auth: boAuth,
        body: { name: 'Kemang Uji SIT', receiptHeader: 'KOTA Kemang' },
      });
      assert.equal(patchProf.status, 200, patchProf.text);

      const posStaff = await call('GET', '/pos/staff', { auth: `Device ${T.kotaKmg}` });
      assert.equal(posStaff.status, 200, posStaff.text);
      assert.equal(posStaff.json.outlet.name, 'Kemang Uji SIT');
      assert.equal(posStaff.json.outlet.timezone, origProf.json.profile.timezone);

      const me = await boMe(boAuth.replace('Bearer ', ''));
      assert.equal(me.status, 200, me.text);
      const kmg = me.json.outlets.find((o) => o.id === ID.outletAKmg);
      assert.equal(kmg?.name, 'Kemang Uji SIT');
    } finally {
      await call('PUT', `/outlets/${ID.outletAKmg}/shift-settings`, {
        auth: boAuth,
        body: origShift.json.settings,
      });
      await call('PATCH', `/outlets/${ID.outletAKmg}/profile`, {
        auth: boAuth,
        body: {
          name: origProf.json.profile.name,
          receiptHeader: origProf.json.profile.receiptHeader ?? '',
        },
      });
    }
  });

  test('metode bayar outlet: tunai selalu aktif (422 CASH_ALWAYS_ACTIVE / NOT_APPLICABLE), qris_dynamic tersembunyi', async (t) => {
    if (guard(t, 'kotaKmg') || needDb(t)) return;
    const ownerAcc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'sit01-pm' });
    const boAuth = `Bearer ${(await boSession(ownerAcc)).accessToken}`;

    const list = await call('GET', `/outlets/${ID.outletAKmg}/payment-methods`, { auth: boAuth });
    assert.equal(list.status, 200, list.text);
    assert.equal(list.json.canEdit, true);
    assert.ok(
      list.json.methods.every((m) => m.kind !== 'qris_dynamic'),
      list.text,
    );
    const cash = list.json.methods.find((m) => m.kind === 'cash');
    assert.ok(cash, list.text);

    assertApiError(
      await call('PATCH', `/outlets/${ID.outletAKmg}/payment-methods/${cash.id}`, {
        auth: boAuth,
        body: { isActive: false },
      }),
      422,
      'CASH_ALWAYS_ACTIVE',
    );
    assertApiError(
      await call('PATCH', `/outlets/${ID.outletAKmg}/payment-methods/${cash.id}`, {
        auth: boAuth,
        body: { requiresReference: true },
      }),
      422,
      'NOT_APPLICABLE',
    );
  });
});

describe('SIT-01 · BP-01 → BP-03/BP-04 Kelola staf BE (CORE_IAM-007) → POS PIN & pencabutan instan', () => {
  test('buat kasir tanpa PIN → set PIN → login & order tunai → reset PIN saat terkunci → pindah outlet & nonaktif 401 instan', async (t) => {
    if (guard(t, 'kota', 'kotaKmg') || needDb(t)) return;
    const ownerAcc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'sit01-stf' });
    const boAuth = `Bearer ${(await boSession(ownerAcc)).accessToken}`;
    const staffName = `Kasir SIT ${Date.now()}`;

    const created = await call('POST', '/iam/staff', {
      auth: boAuth,
      body: { displayName: staffName, roleCode: 'kasir', outlets: [ID.outletA] },
    });
    assert.equal(created.status, 201, created.text);
    const staffId = created.json.id;
    assert.equal(created.json.hasPin, false);

    try {
      // Staf tanpa PIN belum tampil di layar login POS.
      const beforePin = await call('GET', '/pos/staff', { auth: `Device ${T.kota}` });
      assert.equal(beforePin.status, 200, beforePin.text);
      assert.equal(
        beforePin.json.staff.some((s) => s.id === staffId),
        false,
      );

      // Set PIN lewat backoffice → langsung tampil di POS, bisa login PIN & buat order tunai.
      assert.equal(
        (
          await call('PUT', `/iam/staff/${staffId}/pin`, {
            auth: boAuth,
            body: { pin: '482913' },
          })
        ).status,
        204,
      );
      const afterPin = await call('GET', '/pos/staff', { auth: `Device ${T.kota}` });
      assert.ok(afterPin.json.staff.some((s) => s.id === staffId));

      const login1 = await pinLogin(T.kota, staffId, '482913');
      assert.equal(login1.status, 200, login1.text);
      const snpAuth = `Bearer ${login1.json.accessToken}`;
      await ensureShift(snpAuth);
      const ord = await order(snpAuth, cartA(100000));
      assert.equal(ord.status, 201, ord.text);
      assert.equal(ord.json.order.totals.grandTotal, 80500);
      assert.equal(ord.json.order.payment.change, 19500);

      // Kunci PIN (5× salah → 423), lalu reset PIN via PUT /iam/staff/:id/pin → kunci terbuka & PIN baru langsung sah.
      q('delete from iam.pin_device_throttle');
      for (let i = 0; i < 5; i++) await pinLogin(T.kota, staffId, '000001');
      assertApiError(await pinLogin(T.kota, staffId, '482913'), 423, 'PIN_LOCKED');
      q('delete from iam.pin_device_throttle');
      assert.equal(
        (
          await call('PUT', `/iam/staff/${staffId}/pin`, {
            auth: boAuth,
            body: { pin: '593024' },
          })
        ).status,
        204,
      );
      const login2 = await pinLogin(T.kota, staffId, '593024');
      assert.equal(login2.status, 200, login2.text);
      const snpAuth2 = `Bearer ${login2.json.accessToken}`;

      // Pindahkan staf dari SNP ke KMG → token POS SNP langsung 401 (CORE_IAM-003), daftar staf kedua outlet berubah.
      const moved = await call('PATCH', `/iam/staff/${staffId}`, {
        auth: boAuth,
        body: { outlets: [ID.outletAKmg] },
      });
      assert.equal(moved.status, 200, moved.text);
      assertApiError(
        await call('GET', '/shifts/current', { auth: snpAuth2 }),
        401,
        'UNAUTHENTICATED',
      );

      const snpList = await call('GET', '/pos/staff', { auth: `Device ${T.kota}` });
      const kmgList = await call('GET', '/pos/staff', { auth: `Device ${T.kotaKmg}` });
      assert.equal(
        snpList.json.staff.some((s) => s.id === staffId),
        false,
      );
      assert.equal(
        kmgList.json.staff.some((s) => s.id === staffId),
        true,
      );

      // Login di KMG, lalu nonaktifkan → token KMG langsung 401.
      const loginKmg = await pinLogin(T.kotaKmg, staffId, '593024');
      assert.equal(loginKmg.status, 200, loginKmg.text);
      const kmgAuth = `Bearer ${loginKmg.json.accessToken}`;
      const disabled = await call('PATCH', `/iam/staff/${staffId}`, {
        auth: boAuth,
        body: { status: 'disabled' },
      });
      assert.equal(disabled.status, 200, disabled.text);
      assertApiError(
        await call('GET', '/shifts/current', { auth: kmgAuth }),
        401,
        'UNAUTHENTICATED',
      );
    } finally {
      await call('PATCH', `/iam/staff/${staffId}`, {
        auth: boAuth,
        body: { status: 'disabled' },
      });
    }
  });
});

describe('SIT-01 · BP-01/BP-02/BP-04 Seed demo (db:seed:demo) pagar, katalog, order, & isolasi', () => {
  test('pagar CLI db:seed:demo menolak NODE_ENV=production tanpa --allow-demo dan tenant non-demo (KOTA)', (t) => {
    if (!process.env.MIGRATOR_DATABASE_URL || !process.env.DATABASE_URL)
      return t.skip('MIGRATOR_DATABASE_URL/DATABASE_URL kosong — pagar CLI db:seed:demo dilewati');

    // Dist belum di-build → skip beralasan, bukan lulus palsu karena MODULE_NOT_FOUND.
    if (!existsSync(DEMO_CLI))
      return t.skip(
        `${DEMO_CLI} tidak ada — jalankan build @seduhin/api dulu; pagar CLI db:seed:demo dilewati`,
      );

    // Bukti tanpa efek: jumlah baris tenant KOTA + jumlah tenant tidak berubah (hanya bila E2E_DB_URL tersedia).
    const kotaId = DB ? q1(`select id from platform.tenant where code = 'KOTA'`) : undefined;
    if (DB) assert.ok(kotaId, 'prasyarat: tenant KOTA harus ada di DB uji');
    const snapshot = () =>
      DB
        ? q(
            `select (select count(*) from platform.tenant)` +
              SEED_TOUCHED_TABLES.map(
                (tbl) => `, (select count(*) from ${tbl} where tenant_id = ${lit(kotaId)})`,
              ).join('') +
              `, (select count(*) from platform.audit_log where tenant_id = ${lit(kotaId)})`,
          )[0].join('|')
        : null;
    const before = snapshot();

    const prod = runDemoCli([], { ...process.env, NODE_ENV: 'production' });
    assertGuardRejected(
      prod,
      /seed demo ditolak saat NODE_ENV=production tanpa --allow-demo/,
      'seed demo seharusnya ditolak di NODE_ENV=production',
    );

    const nonDemo = runDemoCli(['--tenant-code', 'KOTA'], { ...process.env, NODE_ENV: 'test' });
    assertGuardRejected(
      nonDemo,
      /tenant KOTA sudah ada dan bukan tenant demo \(tanpa jejak provision:tenant seed demo\); seed dibatalkan/,
      'seed demo seharusnya menolak tenant KOTA non-demo',
    );

    assert.equal(
      snapshot(),
      before,
      'pagar db:seed:demo tidak boleh menulis apa pun ke tenant KOTA',
    );
  });

  test('DEMO POS: 5 staf terisolasi, katalog 6 kategori/26 produk/78 varian, order C-1 Rp80.500, barista 403, & isolasi tenant', async (t) => {
    if (guard(t, 'kota') || needDb(t)) return;
    if (!DEMO_TOKEN) return t.skip('E2E_DEVICE_TOKEN_DEMO kosong — uji lintas modul DEMO dilewati');

    const staffRes = await call('GET', '/pos/staff', { auth: `Device ${DEMO_TOKEN}` });
    assert.equal(staffRes.status, 200, staffRes.text);
    const names = staffRes.json.staff.map((s) => s.displayName);
    for (const n of ['Rina Wijaya', 'Darma Putra', 'Sari Lestari', 'Bima Pratama', 'Nadia Putri'])
      assert.ok(names.includes(n), `staf demo ${n} hilang: ${staffRes.text}`);
    for (const foreign of ['Dewi', 'Joko'])
      assert.ok(!names.includes(foreign), `staf tenant lain ${foreign} bocor ke DEMO`);

    const sari = staffRes.json.staff.find((s) => s.displayName === 'Sari Lestari');
    const bima = staffRes.json.staff.find((s) => s.displayName === 'Bima Pratama');
    const sariAuth = `Bearer ${(await pinLogin(DEMO_TOKEN, sari.id, '305903')).json.accessToken}`;
    const bimaAuth = `Bearer ${(await pinLogin(DEMO_TOKEN, bima.id, '406104')).json.accessToken}`;

    const cur = await call('GET', '/shifts/current', { auth: sariAuth });
    assert.equal(cur.status, 200, cur.text);
    assert.equal(cur.json.defaultOpeningFloat, 300000);
    await ensureShift(sariAuth);

    const cat = await call('GET', '/pos/catalog', { auth: sariAuth });
    assert.equal(cat.status, 200, cat.text);
    assert.equal(cat.json.categories.length, 6);
    assert.equal(cat.json.products.length, 26);
    assert.equal(
      cat.json.products.reduce((n, p) => n + p.variants.length, 0),
      78,
    );
    assert.equal(cat.json.taxSettings.taxBp, 1000);
    assert.equal(cat.json.taxSettings.scBp, 500);
    assert.equal(cat.json.taxSettings.cashRoundingMode, 'down');
    assert.equal(cat.json.taxSettings.cashRoundingUnit, 500);

    // Order Aren Palm Latte M (32k) + L (38k) → exact C-1 math: 70.000 + SC 3.500 + PB1 7.350 − 350 = 80.500.
    const aren = cat.json.products.find((p) => p.name === 'Aren Palm Latte');
    assert.ok(aren, 'Aren Palm Latte tidak ada di katalog DEMO');
    const med = aren.variants.find((v) => v.price === 32000);
    const lrg = aren.variants.find((v) => v.price === 38000);
    assert.ok(med && lrg, `varian 32k/38k tidak ditemukan: ${JSON.stringify(aren.variants)}`);

    const ord = await order(sariAuth, {
      serviceType: 'take_away',
      lines: [
        { variantId: med.id, qty: 1 },
        { variantId: lrg.id, qty: 1 },
      ],
      payment: { kind: 'cash', tendered: 100000 },
    });
    assert.equal(ord.status, 201, ord.text);
    assert.equal(ord.json.order.totals.gross, 70000);
    assert.equal(ord.json.order.totals.serviceCharge, 3500);
    assert.equal(ord.json.order.totals.tax, 7350);
    assert.equal(ord.json.order.totals.rounding, -350);
    assert.equal(ord.json.order.totals.grandTotal, 80500);
    assert.equal(ord.json.order.payment.change, 19500);

    // Barista ditolak 403 saat mencoba membuat order.
    const forbid = await order(bimaAuth, {
      serviceType: 'take_away',
      lines: [{ variantId: med.id, qty: 1 }],
      payment: { kind: 'cash', tendered: 50000 },
    });
    assertApiError(forbid, 403, 'FORBIDDEN');

    // Isolasi tenant lintas backoffice: Owner KOTA tidak melihat outlet DEMO (404).
    const demoTenantId = q1(`select id from platform.tenant where code = 'DEMO'`);
    const demoOutletId = q1(
      `select id from iam.outlet where tenant_id = ${lit(demoTenantId)} and code = 'SNP'`,
    );
    const kotaOwner = await createAccount([[ID.tenantA, ID.rina]], { tag: 'sit01-iso' });
    const kotaBo = `Bearer ${(await boSession(kotaOwner)).accessToken}`;
    assertApiError(
      await call('GET', `/outlets/${demoOutletId}/tax-settings`, { auth: kotaBo }),
      404,
      'NOT_FOUND',
    );
  });
});
