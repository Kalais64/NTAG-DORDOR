// CORE_CATALOG-002 (ekspor & impor CSV katalog: menu.csv & modifier.csv, PR #108 + PR #110) ·
// Uji keamanan terhadap API BERJALAN (black-box) + bukti DB role `app` (NOBYPASSRLS).
//
// Cakupan:
//   1. Isolasi tenant: ekspor A↔B terpisah, impor sku/group_code/option_code milik tenant lain → 422 byte-identik
//      tanpa mutasi/audit; decoy header diabaikan; decoy query ditolak 400 (strictObject).
//   2. Otorisasi `catalog.manage` & `@PermissionScope({ scope: 'tenant' })`: Owner & Manager tenant-wide → 200;
//      Manager per-outlet, Kasir, Barista, tanpa peran, peran kustom tanpa izin / per-outlet, cabut izin instan → 403;
//      lintas skema token (tanpa Auth, POS PIN, Device, refresh, alg:none, palsu, kedaluwarsa, user disabled) → 401.
//   3. CSV / Formula Injection (OWASP): sel diawali `=`, `+`, `-`, `@`, `\t`, `\r` & `sort_order` negatif pada
//      ekspor `menu.csv` & `modifier.csv` (`,` & `;`) dinetralkan dengan awalan `'`, roundtrip impor ulang utuh.
//   4. Karakter kontrol / NUL byte (`\0`, ESC/POS, C0/C1, LS/PS, baris baru) di nama & header (422/400, bukan 500),
//      encoding UTF-8 + BOM vs byte tak sah, auto-deteksi pemisah `,`/`;`, kutip rusak, & Content-Type salah.
//   5. Berkas besar (>1 MiB via Content-Length & chunked, auth & unauth), batas 2.000 vs 2.001 baris (413),
//      kolom berlebih (500 ribu koma), & batas 100 galat — tanpa 500/OOM.
//   6. Uang Rupiah bigint (negatif, desimal, float, overflow >RUPIAH_MAX), aturan grup modifier
//      (`MIN_SELECT_UNSATISFIABLE`, `DEFAULT_EXCEEDS_MAX`, `ARCHIVED_DEFAULT`, dll.), dryRun, & idempotensi impor ulang.
//   7. Audit ubah harga & `price_snapshot` append-only (role `app` ditolak UPDATE/DELETE), impor paralel balapan
//      (`pg_advisory_xact_lock` deterministik & 2× paralel berbeda/identik), serta RLS langsung role `app` (8 tabel katalog + audit).
//
// Env: `./lib/e1-client.mjs` + `./lib/pg-admin.mjs` (`E2E_DB_URL`, `E2E_APP_DB_URL`, `E2E_PSQL`).
// Tanpa literal rahasia/JWT di repo — seluruh akun, sandi, kunci, dan token uji dibangkitkan saat runtime.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { after, describe, test } from 'node:test';

import {
  ZERO_UUID,
  boSession,
  createAccount,
  createTenant,
  createUser,
  signTestJwt,
} from './lib/bo-fixture.mjs';
import {
  API,
  ID,
  PIN,
  T,
  assertApiError,
  b64url,
  bearer,
  guard,
  setupApiProbe,
  uuidv7,
} from './lib/e1-client.mjs';
import { APP_DB, DB, holdLock, lit, q, q1, qErr, waitAppBlocked } from './lib/pg-admin.mjs';

setupApiProbe(['kota', 'sinar']);

const MENU_HEADER =
  'sku,category,product,variant,base_price,is_default_variant,taxable,requires_preparation,modifier_groups,sort_order,status';
const MOD_HEADER =
  'group_code,group_name,min_select,max_select,max_qty_per_option,group_sort,option_code,option_name,price_delta,is_default,option_sort,status';

const CSV_MAX_BYTES = 1_048_576;
const CSV_MAX_ROWS = 2_000;
const CSV_MAX_ERRORS = 100;

const createdTenants = [];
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

/** Panggilan HTTP mentah (mendukung `text/csv`, `Buffer`, `ReadableStream`, & inspeksi byte mentah). */
async function callRaw(method, path, { auth, body, contentType, headers = {}, duplex } = {}) {
  const reqHeaders = {
    ...(contentType !== undefined && { 'content-type': contentType }),
    ...(auth && { authorization: auth }),
    ...headers,
  };
  const res = await fetch(`${API}${path}`, {
    method,
    headers: reqHeaders,
    body,
    ...(duplex ? { duplex } : {}),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString('utf8');
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, buf, text, json };
}

const getExport = (kind, auth, qs = '', headers = {}) =>
  callRaw('GET', `/catalog/export/${kind}.csv${qs}`, { auth, headers });

const postImport = (
  kind,
  auth,
  body,
  { qs = '', contentType = 'text/csv', headers = {}, duplex } = {},
) =>
  callRaw('POST', `/catalog/import/${kind}${qs}`, {
    auth,
    body,
    contentType: contentType === null ? undefined : contentType,
    headers,
    duplex,
  });

/**
 * POST mentah via `node:http(s)` agar respons awal 413 (`Connection: close` sebelum seluruh body >1 MiB
 * selesai ditulis) tetap terbaca deterministik tanpa `write ECONNRESET` dari `fetch`/undici.
 */
function postLargeHttp(kind, auth, chunks, { contentLength } = {}) {
  const url = new URL(`${API}/catalog/import/${kind}`);
  const client = url.protocol === 'https:' ? https : http;
  const headers = {
    'content-type': 'text/csv',
    ...(auth ? { authorization: auth } : {}),
    ...(contentLength !== undefined ? { 'content-length': String(contentLength) } : {}),
  };
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = client.request(url, { method: 'POST', headers }, (res) => {
      const bufs = [];
      res.on('data', (c) => bufs.push(c));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        const buf = Buffer.concat(bufs);
        const text = buf.toString('utf8');
        let json;
        try {
          json = text ? JSON.parse(text) : undefined;
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
      });
    });
    req.on('error', (err) => {
      if (!settled && !['ECONNRESET', 'EPIPE'].includes(err.code)) {
        settled = true;
        reject(err);
      }
    });
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

function csvRow(cells, sep = ',') {
  return cells
    .map((c) => {
      const s = String(c);
      return s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    })
    .join(sep);
}

const menuCsv = (rows, sep = ',') =>
  `${MENU_HEADER.replaceAll(',', sep)}\r\n${rows.map((r) => csvRow(r, sep)).join('\r\n')}\r\n`;

const modCsv = (rows, sep = ',') =>
  `${MOD_HEADER.replaceAll(',', sep)}\r\n${rows.map((r) => csvRow(r, sep)).join('\r\n')}\r\n`;

/** Parse CSV mentah TANPA unescape formula — untuk memverifikasi awalan `'` pada hasil ekspor. */
function parseRawCsvCells(rawText, sep = ',') {
  const text = rawText.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const records = [];
  let i = 0;
  while (i < text.length) {
    const cells = [];
    for (;;) {
      let cell = '';
      if (text[i] === '"') {
        i++;
        while (i < text.length) {
          if (text[i] === '"' && text[i + 1] === '"') {
            cell += '"';
            i += 2;
          } else if (text[i] === '"') {
            i++;
            break;
          } else {
            cell += text[i++];
          }
        }
      } else {
        const start = i;
        while (i < text.length && text[i] !== sep && text[i] !== '\n') i++;
        cell = text.slice(start, i);
      }
      cells.push(cell);
      if (text[i] === sep) {
        i++;
        continue;
      }
      if (text[i] === '\n') i++;
      break;
    }
    if (cells.length === 1 && cells[0] === '' && i >= text.length) break;
    records.push(cells);
  }
  return records;
}

function assertSecurityHeaders(headers, { isCsv = false, filename } = {}) {
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('x-frame-options'), 'DENY');
  assert.equal(headers.get('referrer-policy'), 'no-referrer');
  assert.equal(
    headers.get('content-security-policy'),
    "default-src 'none'; frame-ancestors 'none'",
  );
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(headers.get('x-powered-by'), null);
  if (isCsv) {
    assert.equal(headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(headers.get('content-disposition'), `attachment; filename="${filename}"`);
  }
}

async function loginBackoffice(tenantId, userId, tag) {
  const acc = await createAccount([[tenantId, userId]], { tag });
  createdAccounts.push(acc.id);
  const sess = await boSession(acc);
  issuedTokens.add(sess.accessToken);
  issuedTokens.add(sess.refreshToken);
  return { acc, sess, auth: `Bearer ${sess.accessToken}` };
}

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
     values (${lit(uuidv7())}, ${lit(tenantId)}, ${lit(userId)}, ${lit(roleId)}, ${outletId ? lit(outletId) : 'null'})`,
  );
  return { roleId, userId };
}

const randOutletCode = (prefix) => {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let out = prefix;
  for (const b of randomBytes(4)) out += letters[b % letters.length];
  return out;
};

/**
 * Buat tenant uji terisolasi (2 outlet aktif, Owner tenant-wide berizin `catalog.manage`,
 * 1 kategori + 1 produk + 2 varian `V...` + 1 grup modifier 2 opsi) agar data seed E1 tetap bersih.
 */
async function createIsolatedCatalogTenant(tag) {
  const t = createTenant('active');
  createdTenants.push(t.tenantId);
  const outlet1 = uuidv7();
  const outlet2 = uuidv7();
  const c1 = randOutletCode('A');
  const c2 = randOutletCode('B');
  const ownerRoleId = uuidv7();
  const catId = uuidv7();
  const prodId = uuidv7();
  const varM = uuidv7();
  const varL = uuidv7();
  const skuM = `VM${randomBytes(3).toString('hex').toUpperCase()}`;
  const skuL = `VL${randomBytes(3).toString('hex').toUpperCase()}`;
  const grpId = uuidv7();
  const opt1Id = uuidv7();
  const opt2Id = uuidv7();
  const grpCode = `G${randomBytes(3).toString('hex').toUpperCase()}`;
  const opt1Code = `O${randomBytes(3).toString('hex').toUpperCase()}`;
  const opt2Code = `O${randomBytes(3).toString('hex').toUpperCase()}`;
  const linkId = uuidv7();
  q(
    [
      `insert into iam.outlet (id, tenant_id, code, name, timezone, day_cutoff, status) values
         (${lit(outlet1)}, ${lit(t.tenantId)}, ${lit(c1)}, ${lit(`Outlet 1 ${tag}`)}, 'Asia/Jakarta', '05:00', 'active'),
         (${lit(outlet2)}, ${lit(t.tenantId)}, ${lit(c2)}, ${lit(`Outlet 2 ${tag}`)}, 'Asia/Jakarta', '05:00', 'active')`,
      `insert into iam.role (id, tenant_id, code, name, is_system)
       values (${lit(ownerRoleId)}, ${lit(t.tenantId)}, 'owner', 'Owner', true)`,
      `insert into iam.role_permission (id, tenant_id, role_id, permission)
       values (${lit(uuidv7())}, ${lit(t.tenantId)}, ${lit(ownerRoleId)}, 'catalog.manage')`,
      `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
       values (${lit(uuidv7())}, ${lit(t.tenantId)}, ${lit(t.userId)}, ${lit(ownerRoleId)}, null)`,
      `insert into catalog.category (id, tenant_id, name, sort_order, status)
       values (${lit(catId)}, ${lit(t.tenantId)}, 'Kopi', 1, 'active')`,
      `insert into catalog.product (id, tenant_id, category_id, name, taxable, requires_preparation, status)
       values (${lit(prodId)}, ${lit(t.tenantId)}, ${lit(catId)}, 'Latte Uji', true, true, 'active')`,
      `insert into catalog.variant (id, tenant_id, product_id, sku, name, base_price, is_default, status) values
         (${lit(varM)}, ${lit(t.tenantId)}, ${lit(prodId)}, ${lit(skuM)}, 'Medium', 30000, true, 'active'),
         (${lit(varL)}, ${lit(t.tenantId)}, ${lit(prodId)}, ${lit(skuL)}, 'Large', 36000, false, 'active')`,
      `insert into catalog.modifier_group (id, tenant_id, code, name, min_select, max_select, max_qty_per_option, sort_order, status)
       values (${lit(grpId)}, ${lit(t.tenantId)}, ${lit(grpCode)}, 'Susu', 1, 1, 1, 1, 'active')`,
      `insert into catalog.modifier_option (id, tenant_id, group_id, code, name, price_delta, is_default, sort_order, status) values
         (${lit(opt1Id)}, ${lit(t.tenantId)}, ${lit(grpId)}, ${lit(opt1Code)}, 'Fresh Milk', 0, true, 1, 'active'),
         (${lit(opt2Id)}, ${lit(t.tenantId)}, ${lit(grpId)}, ${lit(opt2Code)}, 'Oat Milk', 8000, false, 2, 'active')`,
      `insert into catalog.product_modifier_group (id, tenant_id, product_id, group_id, sort_order, status)
       values (${lit(linkId)}, ${lit(t.tenantId)}, ${lit(prodId)}, ${lit(grpId)}, 0, 'active')`,
    ].join(';\n'),
  );

  const owner = await loginBackoffice(t.tenantId, t.userId, `cat-${tag}`);
  return {
    tenantId: t.tenantId,
    userId: t.userId,
    outlets: [outlet1, outlet2],
    catId,
    prodId,
    varM,
    varL,
    skuM,
    skuL,
    grpId,
    grpCode,
    opt1Id,
    opt2Id,
    opt1Code,
    opt2Code,
    owner,
  };
}

const tenantStateCounts = (tenantId) => {
  const row = q(
    `select
       (select count(*) from catalog.category where tenant_id = ${lit(tenantId)}),
       (select count(*) from catalog.product where tenant_id = ${lit(tenantId)}),
       (select count(*) from catalog.variant where tenant_id = ${lit(tenantId)}),
       (select count(*) from catalog.modifier_group where tenant_id = ${lit(tenantId)}),
       (select count(*) from catalog.modifier_option where tenant_id = ${lit(tenantId)}),
       (select coalesce(sum(version), 0) from catalog.catalog_version where tenant_id = ${lit(tenantId)}),
       (select count(*) from catalog.price_snapshot where tenant_id = ${lit(tenantId)}),
       (select count(*) from platform.outbox_event where tenant_id = ${lit(tenantId)}),
       (select count(*) from platform.audit_log where tenant_id = ${lit(tenantId)} and action like 'catalog.%')`,
  )[0];
  return row.map(Number);
};

const versionsOf = (tenantId) =>
  Object.fromEntries(
    q(
      `select outlet_id, version from catalog.catalog_version where tenant_id = ${lit(tenantId)} order by outlet_id`,
    ).map(([o, v]) => [o, Number(v)]),
  );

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
  if (createdTenants.length) {
    const tids = createdTenants.map(lit).join(',');
    q(
      [
        `delete from platform.audit_log where tenant_id in (${tids})`,
        `delete from platform.outbox_event where tenant_id in (${tids})`,
        `delete from catalog.price_snapshot where tenant_id in (${tids})`,
        `delete from catalog.catalog_version where tenant_id in (${tids})`,
        `delete from catalog.product_modifier_group where tenant_id in (${tids})`,
        `delete from catalog.modifier_option where tenant_id in (${tids})`,
        `delete from catalog.modifier_group where tenant_id in (${tids})`,
        `delete from catalog.variant where tenant_id in (${tids})`,
        `delete from catalog.product where tenant_id in (${tids})`,
        `delete from catalog.category where tenant_id in (${tids})`,
        `delete from iam.auth_session where tenant_id in (${tids})`,
        `delete from iam.user_outlet_role where tenant_id in (${tids})`,
        `delete from iam.role_permission where tenant_id in (${tids})`,
        `delete from iam.role where tenant_id in (${tids})`,
        `delete from iam.outlet where tenant_id in (${tids})`,
        `delete from platform.user_tenant_membership where tenant_id in (${tids})`,
        `delete from iam."user" where tenant_id in (${tids})`,
        `delete from platform.tenant where id in (${tids})`,
      ].join(';\n'),
    );
  }
  if (createdUsers.length) {
    const uids = createdUsers.map(lit).join(',');
    q(
      [
        `delete from iam.auth_session where user_id in (${uids})`,
        `delete from platform.user_tenant_membership where user_id in (${uids})`,
        `delete from iam.user_outlet_role where user_id in (${uids})`,
        `delete from iam."user" where id in (${uids})`,
      ].join(';\n'),
    );
  }
  if (createdRoles.length) {
    const rids = createdRoles.map(lit).join(',');
    q(
      [
        `delete from iam.role_permission where role_id in (${rids})`,
        `delete from iam.role where id in (${rids})`,
      ].join(';\n'),
    );
  }
  if (createdAccounts.length) {
    const aids = createdAccounts.map(lit).join(',');
    q(
      [
        `delete from iam.auth_session where account_id in (${aids})`,
        `delete from platform.account_login_grant where account_id in (${aids})`,
        `delete from platform.user_tenant_membership where account_id in (${aids})`,
        `delete from platform.account where id in (${aids})`,
      ].join(';\n'),
    );
  }
});

describe('1. Isolasi tenant (ekspor, impor lintas tenant, & decoy header/query)', () => {
  test('Ekspor menu.csv & modifier.csv A↔B terisolasi total + header keamanan lengkap', async (t) => {
    if (dbGuard(t)) return;
    const isoA = await createIsolatedCatalogTenant('exp-a');
    const isoB = await createIsolatedCatalogTenant('exp-b');

    for (const del of ['comma', 'semicolon']) {
      const expMenuA = await getExport('menu', isoA.owner.auth, `?delimiter=${del}`);
      assert.equal(expMenuA.status, 200, expMenuA.text);
      assertSecurityHeaders(expMenuA.headers, { isCsv: true, filename: 'menu.csv' });
      assert.ok(expMenuA.text.includes(isoA.skuM), 'ekspor A wajib memuat SKU A');
      assert.ok(!expMenuA.text.includes(isoB.skuM), 'ekspor A bocor SKU B');
      assert.ok(!expMenuA.text.includes('AREN-M'), 'ekspor isoA bocor SKU KOTA');

      const expModA = await getExport('modifier', isoA.owner.auth, `?delimiter=${del}`);
      assert.equal(expModA.status, 200, expModA.text);
      assertSecurityHeaders(expModA.headers, { isCsv: true, filename: 'modifier.csv' });
      assert.ok(expModA.text.includes(isoA.grpCode), 'ekspor modifier A wajib memuat grup A');
      assert.ok(expModA.text.includes(isoA.opt1Code), 'ekspor modifier A wajib memuat opsi A');
      assert.ok(!expModA.text.includes(isoB.grpCode), 'ekspor modifier A bocor grup B');
      assert.ok(!expModA.text.includes(isoB.opt1Code), 'ekspor modifier A bocor opsi B');
    }

    // Juga cek tenant seed E1 (KOTA vs SINAR) tidak saling bocor.
    const ownerKota = await loginBackoffice(ID.tenantA, ID.rina, 'cat-kota');
    const ownerSinar = await loginBackoffice(ID.tenantB, ID.andi, 'cat-sinar');
    const kotaMenu = await getExport('menu', ownerKota.auth);
    const sinarMenu = await getExport('menu', ownerSinar.auth);
    assert.equal(kotaMenu.status, 200);
    assert.equal(sinarMenu.status, 200);
    assert.ok(kotaMenu.text.includes('AREN-M') && !kotaMenu.text.includes('AMER-M'));
    assert.ok(sinarMenu.text.includes('AMER-M') && !sinarMenu.text.includes('AREN-M'));
  });

  test('Impor SKU, group_code, & option_code milik tenant lain → 422 byte-identik tanpa mutasi atau audit', async (t) => {
    if (dbGuard(t)) return;
    const isoA = await createIsolatedCatalogTenant('xten-a');
    const isoB = await createIsolatedCatalogTenant('xten-b');
    const beforeA = tenantStateCounts(isoA.tenantId);
    const beforeB = tenantStateCounts(isoB.tenantId);

    // 1. SKU milik tenant B di menu.csv tenant A vs SKU acak non-eksisten → 422 SKU_NOT_FOUND byte-identik.
    const crossSku = await postImport(
      'menu',
      isoA.owner.auth,
      menuCsv([
        [isoB.skuM, 'Kopi', 'Hack B', 'Medium', '100', 'ya', 'ya', 'ya', '', '1', 'active'],
      ]),
    );
    const missingSku = await postImport(
      'menu',
      isoA.owner.auth,
      menuCsv([
        ['VZZZZZZ', 'Kopi', 'Hack B', 'Medium', '100', 'ya', 'ya', 'ya', '', '1', 'active'],
      ]),
    );
    assertApiError(crossSku, 422, 'CSV_INVALID');
    assert.equal(
      crossSku.text,
      missingSku.text,
      'respons SKU tenant B harus byte-identik SKU acak',
    );
    assert.deepEqual(crossSku.json.details.errors, [
      { row: 2, column: 'sku', code: 'SKU_NOT_FOUND' },
    ]);

    // 2. modifier_groups kode milik tenant B di menu.csv tenant A → 422 GROUP_CODE_UNKNOWN byte-identik.
    const crossLink = await postImport(
      'menu',
      isoA.owner.auth,
      menuCsv([
        [
          isoA.skuM,
          'Kopi',
          'Latte Uji',
          'Medium',
          '30000',
          'ya',
          'ya',
          'ya',
          isoB.grpCode,
          '1',
          'active',
        ],
      ]),
    );
    const missingLink = await postImport(
      'menu',
      isoA.owner.auth,
      menuCsv([
        [
          isoA.skuM,
          'Kopi',
          'Latte Uji',
          'Medium',
          '30000',
          'ya',
          'ya',
          'ya',
          'GZZZZZZ',
          '1',
          'active',
        ],
      ]),
    );
    assertApiError(crossLink, 422, 'CSV_INVALID');
    assert.equal(crossLink.text, missingLink.text);
    assert.deepEqual(crossLink.json.details.errors, [
      { row: 2, column: 'modifier_groups', code: 'GROUP_CODE_UNKNOWN' },
    ]);

    // 3. group_code & option_code milik tenant B di modifier.csv tenant A → 422 CODE_NOT_FOUND byte-identik.
    const crossMod = await postImport(
      'modifier',
      isoA.owner.auth,
      modCsv([
        [
          isoB.grpCode,
          'Susu Hack',
          '1',
          '1',
          '1',
          '1',
          isoB.opt1Code,
          'Air',
          '0',
          'ya',
          '1',
          'active',
        ],
      ]),
    );
    const missingMod = await postImport(
      'modifier',
      isoA.owner.auth,
      modCsv([
        ['GZZZZZZ', 'Susu Hack', '1', '1', '1', '1', 'OZZZZZZ', 'Air', '0', 'ya', '1', 'active'],
      ]),
    );
    assertApiError(crossMod, 422, 'CSV_INVALID');
    assert.equal(crossMod.text, missingMod.text);
    assert.ok(
      crossMod.json.details.errors.some(
        (e) => e.column === 'group_code' && e.code === 'CODE_NOT_FOUND',
      ),
    );

    // 4. group_code valid milik A tapi option_code milik tenant B → 422 CODE_NOT_FOUND byte-identik.
    const crossOpt = await postImport(
      'modifier',
      isoA.owner.auth,
      modCsv([
        [
          isoA.grpCode,
          'Susu',
          '1',
          '1',
          '1',
          '1',
          isoB.opt1Code,
          'Air',
          '0',
          'tidak',
          '2',
          'active',
        ],
      ]),
    );
    const missingOpt = await postImport(
      'modifier',
      isoA.owner.auth,
      modCsv([
        [isoA.grpCode, 'Susu', '1', '1', '1', '1', 'OZZZZZZ', 'Air', '0', 'tidak', '2', 'active'],
      ]),
    );
    assertApiError(crossOpt, 422, 'CSV_INVALID');
    assert.equal(crossOpt.text, missingOpt.text);
    assert.deepEqual(crossOpt.json.details.errors, [
      { row: 2, column: 'option_code', code: 'CODE_NOT_FOUND' },
    ]);

    assert.deepEqual(
      tenantStateCounts(isoA.tenantId),
      beforeA,
      'tenant A berubah setelah impor ditolak',
    );
    assert.deepEqual(
      tenantStateCounts(isoB.tenantId),
      beforeB,
      'tenant B berubah oleh serangan lintas tenant',
    );
    assert.equal(
      q1(`select base_price from catalog.variant where id = ${lit(isoB.varM)}`),
      '30000',
      'harga varian B ikut berubah',
    );
  });

  test('Decoy header tenant/outlet diabaikan & decoy query parameter ditolak 400 strictObject', async (t) => {
    if (dbGuard(t)) return;
    const ownerA = await loginBackoffice(ID.tenantA, ID.rina, 'cat-decoy');
    const decoyHeaders = {
      'x-tenant-id': ID.tenantB,
      'x-outlet-id': ID.outletB,
      'x-forwarded-tenant': ID.tenantB,
    };

    const exp = await getExport('menu', ownerA.auth, '', decoyHeaders);
    assert.equal(exp.status, 200);
    assert.ok(exp.text.includes('AREN-M') && !exp.text.includes('AMER-M'));

    for (const [method, path] of [
      ['GET', `/catalog/export/menu.csv?delimiter=comma&tenantId=${ID.tenantB}`],
      ['GET', `/catalog/export/modifier.csv?outletId=${ID.outletB}`],
      ['GET', '/catalog/export/menu.csv?delimiter=tab'],
      ['POST', `/catalog/import/menu?dryRun=true&tenantId=${ID.tenantB}`],
      ['POST', `/catalog/import/modifier?dryRun=true&outletId=${ID.outletB}`],
      ['POST', '/catalog/import/menu?dryRun=1'],
    ]) {
      const r = await callRaw(method, path, {
        auth: ownerA.auth,
        ...(method === 'POST' ? { body: `${MENU_HEADER}\r\n`, contentType: 'text/csv' } : {}),
      });
      assertApiError(r, 400, 'VALIDATION');
    }
  });
});

describe('2. Otorisasi catalog.manage, @PermissionScope(tenant), & lintas skema token', () => {
  test('Matriks peran (Owner/Manager tenant-wide vs Manager per-outlet/Kasir/Barista/kustom/cabut izin) pada 4 rute', async (t) => {
    if (dbGuard(t)) return;
    const owner = await loginBackoffice(ID.tenantA, ID.rina, 'cat-auth-owner');
    const brandMgrId = createStaffWithSystemRole(ID.tenantA, 'manager', null, 'QA Brand Mgr');
    const outletMgrId = createStaffWithSystemRole(
      ID.tenantA,
      'manager',
      ID.outletA,
      'QA Outlet Mgr',
    );
    const noRoleId = createUser(ID.tenantA, 'QA Tanpa Peran');
    createdUsers.push(noRoleId);
    const otherPerm = createCustomRoleStaff(
      ID.tenantA,
      null,
      ['pos.settings.edit', 'iam.staff.manage'],
      'cat-noperm',
    );
    const outletCatPerm = createCustomRoleStaff(
      ID.tenantA,
      ID.outletA,
      ['catalog.manage'],
      'cat-outlet-only',
    );
    const revocable = createCustomRoleStaff(ID.tenantA, null, ['catalog.manage'], 'cat-revoke');

    const brandMgr = await loginBackoffice(ID.tenantA, brandMgrId, 'cat-bm');
    const outletMgr = await loginBackoffice(ID.tenantA, outletMgrId, 'cat-om');
    const kasir = await loginBackoffice(ID.tenantA, ID.sari, 'cat-kasir');
    const barista = await loginBackoffice(ID.tenantA, ID.bima, 'cat-barista');
    const noRole = await loginBackoffice(ID.tenantA, noRoleId, 'cat-norole');
    const otherPermSess = await loginBackoffice(ID.tenantA, otherPerm.userId, 'cat-otherperm');
    const outletCatSess = await loginBackoffice(ID.tenantA, outletCatPerm.userId, 'cat-outperm');
    const revocableSess = await loginBackoffice(ID.tenantA, revocable.userId, 'cat-rev');

    const emptyMenu = `${MENU_HEADER}\r\n`;
    const emptyMod = `${MOD_HEADER}\r\n`;

    // Owner, Manager tenant-wide, dan custom role tenant-wide dengan `catalog.manage` → 200 di seluruh 4 rute.
    for (const [label, sess] of [
      ['owner', owner],
      ['brandManager', brandMgr],
      ['customTenantWide', revocableSess],
    ]) {
      assert.equal((await getExport('menu', sess.auth)).status, 200, `${label} export menu`);
      assert.equal(
        (await getExport('modifier', sess.auth)).status,
        200,
        `${label} export modifier`,
      );
      assert.equal(
        (await postImport('menu', sess.auth, emptyMenu, { qs: '?dryRun=true' })).status,
        200,
        `${label} import menu`,
      );
      assert.equal(
        (await postImport('modifier', sess.auth, emptyMod, { qs: '?dryRun=true' })).status,
        200,
        `${label} import modifier`,
      );
    }

    // Manager per-outlet, Kasir, Barista, tanpa peran, izin lain, & catalog.manage per-outlet → 403 di seluruh 4 rute.
    for (const [label, sess] of [
      ['outletManager', outletMgr],
      ['kasir', kasir],
      ['barista', barista],
      ['noRole', noRole],
      ['otherPermissions', otherPermSess],
      ['outletScopedCatalogManage', outletCatSess],
    ]) {
      for (const res of [
        await getExport('menu', sess.auth),
        await getExport('modifier', sess.auth),
        await postImport('menu', sess.auth, emptyMenu, { qs: '?dryRun=true' }),
        await postImport('modifier', sess.auth, emptyMod, { qs: '?dryRun=true' }),
      ]) {
        assertApiError(res, 403, 'FORBIDDEN');
        assert.equal(res.status, 403, `${label} seharusnya 403`);
      }
    }

    // Cabut izin `catalog.manage` di DB → JWT backoffice yang SAMA langsung 403 (efektif instan).
    q(`delete from iam.role_permission where role_id = ${lit(revocable.roleId)}`);
    assertApiError(await getExport('menu', revocableSess.auth), 403, 'FORBIDDEN');
    assertApiError(await getExport('modifier', revocableSess.auth), 403, 'FORBIDDEN');
    assertApiError(
      await postImport('menu', revocableSess.auth, emptyMenu, { qs: '?dryRun=true' }),
      403,
      'FORBIDDEN',
    );
    assertApiError(
      await postImport('modifier', revocableSess.auth, emptyMod, { qs: '?dryRun=true' }),
      403,
      'FORBIDDEN',
    );
  });

  test('Lintas skema token (tanpa Auth, POS PIN, Device, refresh, alg:none, palsu, expired) & user disabled → 401', async (t) => {
    if (dbGuard(t, 'kota')) return;
    const owner = await loginBackoffice(ID.tenantA, ID.rina, 'cat-tok-owner');
    const posBearer = await bearer(T.kota, ID.rina, PIN.rina);

    const { privateKey: rogueKey } = generateKeyPairSync('ed25519');
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      typ: 'backoffice',
      tid: ID.tenantA,
      sub: ID.rina,
      aid: owner.acc.id,
      atv: 1,
      iat: now,
      exp: now + 300,
    };
    const algNone = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(claims)}.`;
    const rogueInput = `${b64url({ alg: 'EdDSA', kid: 'k1' })}.${b64url(claims)}`;
    const rogueJwt = `${rogueInput}.${sign(null, Buffer.from(rogueInput), rogueKey).toString('base64url')}`;
    const expiredJwt = signTestJwt(
      { typ: 'backoffice', tid: ID.tenantA, sub: ID.rina, aid: owner.acc.id, atv: 1 },
      { iat: now - 600, exp: now - 60 },
    );

    const disabledUid = createStaffWithSystemRole(ID.tenantA, 'owner', null, 'QA Disabled Owner');
    const disabledSess = await loginBackoffice(ID.tenantA, disabledUid, 'cat-disabled');
    q(`update iam."user" set status = 'disabled' where id = ${lit(disabledUid)}`);

    const badAuths = [
      ['noAuth', undefined],
      ['posPinBearer', posBearer],
      ['deviceToken', `Device ${T.kota}`],
      ['refreshAsBearer', `Bearer ${owner.sess.refreshToken}`],
      ['algNone', `Bearer ${algNone}`],
      ['rogueEd25519', `Bearer ${rogueJwt}`],
      ...(expiredJwt ? [['expiredJwt', `Bearer ${expiredJwt}`]] : []),
      ['disabledUser', disabledSess.auth],
    ];

    for (const [label, auth] of badAuths) {
      assertApiError(await getExport('menu', auth), 401, 'UNAUTHENTICATED');
      assertApiError(await getExport('modifier', auth), 401, 'UNAUTHENTICATED');
      assertApiError(
        await postImport('menu', auth, `${MENU_HEADER}\r\n`, { qs: '?dryRun=true' }),
        401,
        'UNAUTHENTICATED',
      );
      assertApiError(
        await postImport('modifier', auth, `${MOD_HEADER}\r\n`, { qs: '?dryRun=true' }),
        401,
        'UNAUTHENTICATED',
      );
      assert.ok(label);
    }
  });
});

describe('3. CSV / Formula Injection (OWASP) pada ekspor & roundtrip impor', () => {
  test('Sel diawali =, +, -, @, tab (0x09), CR (0x0D) & sort_order negatif dinetralkan pada menu.csv & modifier.csv', async (t) => {
    if (dbGuard(t)) return;
    const iso = await createIsolatedCatalogTenant('formula');

    // 1. Impor nama yang diawali 4 pemicu printable OWASP (`=`, `+`, `-`, `@`) + sort_order negatif.
    const formulaMenu = menuCsv([
      [
        '',
        '=CAT("x")',
        '=HYPERLINK("http://evil.example","klik")',
        "+cmd|' /C calc'!A0",
        '25000',
        'ya',
        'ya',
        'ya',
        '',
        '-5',
        'active',
      ],
      ['', '-NegCat', '@SUM(1+1)*cmd', '-2+3', '15000', 'ya', 'ya', 'ya', '', '1', 'active'],
    ]);
    const impM = await postImport('menu', iso.owner.auth, formulaMenu);
    assert.equal(impM.status, 200, impM.text);
    assert.equal(impM.json.applied, true);
    assert.equal(impM.json.summary.created, 2);

    const formulaMod = modCsv([
      ['', '=MODGRP("x")', '0', '2', '1', '-3', '', '+OptFormula', '1000', 'tidak', '-2', 'active'],
      ['', '=MODGRP("x")', '0', '2', '1', '-3', '', '@OptAt', '2000', 'tidak', '1', 'active'],
      ['', '=MODGRP("x")', '0', '2', '1', '-3', '', '-OptMinus', '3000', 'tidak', '2', 'active'],
    ]);
    const impG = await postImport('modifier', iso.owner.auth, formulaMod);
    assert.equal(impG.status, 200, impG.text);
    assert.equal(impG.json.applied, true);

    // 2. Uji ekspor (`,` & `;`) + roundtrip impor ulang (harus unchanged, tidak menggandakan `'`).
    const FORMULA_LEAD = /^[=+\-@\t\r]/;
    for (const [del, sep] of [
      ['comma', ','],
      ['semicolon', ';'],
    ]) {
      const expM = await getExport('menu', iso.owner.auth, `?delimiter=${del}`);
      assert.equal(expM.status, 200);
      const rowsM = parseRawCsvCells(expM.text, sep);
      const dataM = rowsM.slice(1);
      for (const r of dataM) {
        for (const cell of r) {
          assert.ok(
            !FORMULA_LEAD.test(cell),
            `sel ekspor menu (${del}) tidak dinetralkan: ${JSON.stringify(cell)}`,
          );
        }
      }
      assert.ok(dataM.some((r) => r[1] === `'=CAT("x")`));
      assert.ok(dataM.some((r) => r[2] === `'=HYPERLINK("http://evil.example","klik")`));
      assert.ok(dataM.some((r) => r[3] === `'+cmd|' /C calc'!A0`));
      assert.ok(dataM.some((r) => r[2] === `'@SUM(1+1)*cmd` && r[3] === `'-2+3`));
      assert.ok(dataM.some((r) => r[9] === `'-5`));

      const roundM = await postImport('menu', iso.owner.auth, expM.text);
      assert.equal(roundM.status, 200, roundM.text);
      assert.equal(
        roundM.json.applied,
        false,
        `roundtrip formula menu (${del}) seharusnya unchanged`,
      );

      const expG = await getExport('modifier', iso.owner.auth, `?delimiter=${del}`);
      assert.equal(expG.status, 200);
      const rowsG = parseRawCsvCells(expG.text, sep);
      const dataG = rowsG.slice(1);
      for (const r of dataG) {
        for (const cell of r) {
          assert.ok(
            !FORMULA_LEAD.test(cell),
            `sel ekspor modifier (${del}) tidak dinetralkan: ${JSON.stringify(cell)}`,
          );
        }
      }
      assert.ok(
        dataG.some(
          (r) =>
            r[1] === `'=MODGRP("x")` &&
            r[5] === `'-3` &&
            r[7] === `'+OptFormula` &&
            r[10] === `'-2`,
        ),
      );
      assert.ok(dataG.some((r) => r[7] === `'@OptAt`));
      assert.ok(dataG.some((r) => r[7] === `'-OptMinus`));

      const roundG = await postImport('modifier', iso.owner.auth, expG.text);
      assert.equal(roundG.status, 200, roundG.text);
      assert.equal(
        roundG.json.applied,
        false,
        `roundtrip formula modifier (${del}) seharusnya unchanged`,
      );
    }

    // 3. Seed langsung DB baris diawali TAB (0x09) & CR (0x0D) — ekspor WAJIB menetralkan keduanya juga.
    const tabCatId = uuidv7();
    const tabProdId = uuidv7();
    const tabVarId = uuidv7();
    const crVarId = uuidv7();
    q(
      `insert into catalog.category (id, tenant_id, name, sort_order, status)
       values (${lit(tabCatId)}, ${lit(iso.tenantId)}, E'\\t=TabCat', 2, 'active')`,
    );
    q(
      `insert into catalog.product (id, tenant_id, category_id, name, taxable, requires_preparation, status)
       values (${lit(tabProdId)}, ${lit(iso.tenantId)}, ${lit(tabCatId)}, E'\\r=CrProd', true, true, 'active')`,
    );
    q(
      `insert into catalog.variant (id, tenant_id, product_id, sku, name, base_price, is_default, status) values
         (${lit(tabVarId)}, ${lit(iso.tenantId)}, ${lit(tabProdId)}, 'VTAB001', E'\\t+TabVar', 10000, true, 'active'),
         (${lit(crVarId)}, ${lit(iso.tenantId)}, ${lit(tabProdId)}, 'VCR0001', E'\\r-CrVar', 12000, false, 'active')`,
    );
    const expCtrl = await getExport('menu', iso.owner.auth);
    assert.equal(expCtrl.status, 200);
    const ctrlRows = parseRawCsvCells(expCtrl.text, ',').slice(1);
    const tabRow = ctrlRows.find((r) => r[0] === 'VTAB001');
    const crRow = ctrlRows.find((r) => r[0] === 'VCR0001');
    assert.ok(tabRow && crRow, 'baris TAB/CR harus muncul di ekspor');
    assert.equal(tabRow[1], `'\t=TabCat`);
    assert.equal(tabRow[2], `'\r=CrProd`);
    assert.equal(tabRow[3], `'\t+TabVar`);
    assert.equal(crRow[3], `'\r-CrVar`);
  });
});

describe('4. Karakter kontrol / NUL byte, encoding (BOM/UTF-8/pemisah), & sintaks CSV', () => {
  test('Karakter kontrol/NUL/ESC-POS/C0/C1/baris baru di nama, harga, & header → 422/400 (bukan 500), 0 mutasi DB', async (t) => {
    if (dbGuard(t)) return;
    const iso = await createIsolatedCatalogTenant('ctrl');
    const before = tenantStateCounts(iso.tenantId);
    const logOffset = process.env.E2E_API_LOG ? readFileSync(process.env.E2E_API_LOG).length : 0;

    const payloads = [
      ['nul_mid', 'Kopi\x00Susu'],
      ['nul_lead', '\x00Kopi'],
      ['nul_only', '\x00'],
      ['esc_init', 'Kopi\x1b@A'],
      ['esc_drawer', 'Kopi\x1bp\x01\x19\xfa'],
      ['gs_cut', 'Kopi\x1dV\x01'],
      ['bel', 'Kopi\x07'],
      ['bs', 'Kopi\x08A'],
      ['del', 'Kopi\x7fA'],
      ['c1_nel', 'Kopi\u0085A'],
      ['c1_csi', 'Kopi\u009bA'],
      ['lf_mid', 'Ko\npi'],
      ['cr_mid', 'Ko\rpi'],
      ['tab_mid', 'Ko\tpi'],
      ['ls_mid', 'Ko\u2028pi'],
      ['ps_mid', 'Ko\u2029pi'],
    ];

    for (const [label, bad] of payloads) {
      const rMenu = await postImport(
        'menu',
        iso.owner.auth,
        menuCsv([['', 'Kopi', bad, 'Reg', '20000', 'ya', 'ya', 'ya', '', '1', 'active']]),
      );
      assertApiError(rMenu, 422, 'CSV_INVALID');
      assert.equal(rMenu.json.details.errors[0]?.code, 'TEXT_INVALID', `menu ${label}`);

      const rMod = await postImport(
        'modifier',
        iso.owner.auth,
        modCsv([['', bad, '0', '1', '1', '1', '', 'Normal', '0', 'tidak', '1', 'active']]),
      );
      assertApiError(rMod, 422, 'CSV_INVALID');
      assert.equal(rMod.json.details.errors[0]?.code, 'TEXT_INVALID', `modifier ${label}`);
    }

    // NUL byte di SKU, kategori, varian, & harga → 422 (bukan 500).
    for (const row of [
      ['SKU\x001', 'Kopi', 'Latte', 'Reg', '20000', 'ya', 'ya', 'ya', '', '1', 'active'],
      ['', 'Ko\x00pi', 'Latte', 'Reg', '20000', 'ya', 'ya', 'ya', '', '1', 'active'],
      ['', 'Kopi', 'Latte', 'Re\x00g', '20000', 'ya', 'ya', 'ya', '', '1', 'active'],
      ['', 'Kopi', 'Latte', 'Reg', '20\x00000', 'ya', 'ya', 'ya', '', '1', 'active'],
    ]) {
      const r = await postImport('menu', iso.owner.auth, menuCsv([row]));
      assertApiError(r, 422, 'CSV_INVALID');
    }

    // NUL & kontrol di baris header → 400 CSV_HEADER_INVALID (bukan 500).
    for (const badHdr of [
      `sku\x00,category,product,variant,base_price,is_default_variant,taxable,requires_preparation,modifier_groups,sort_order,status\r\n`,
      `sku,category\x1b@,product,variant,base_price,is_default_variant,taxable,requires_preparation,modifier_groups,sort_order,status\r\n`,
      // QA-CAT002-01 (regresi): header asing ±900 KB tidak dipantulkan mentah.
      `\x00${'a'.repeat(900_000)},sku,category,product,variant,base_price,is_default_variant,taxable,requires_preparation,modifier_groups,sort_order,status\r\n`,
    ]) {
      const r = await postImport('menu', iso.owner.auth, badHdr);
      assertApiError(r, 400, 'CSV_HEADER_INVALID');
      assert.ok(
        r.json.message.length <= 120,
        `pesan galat header tidak dibatasi: len=${r.json.message.length}`,
      );
      assert.equal(/\p{Cc}/u.test(r.json.message), false, 'pesan galat memuat karakter kontrol');
    }

    assert.deepEqual(
      tenantStateCounts(iso.tenantId),
      before,
      'DB tidak boleh berubah saat input kontrol ditolak',
    );
    if (process.env.E2E_API_LOG) {
      const added = readFileSync(process.env.E2E_API_LOG).subarray(logOffset);
      assert.equal(added.includes(0x00), false, 'log API tidak boleh memuat byte NUL mentah');
    }
  });

  test('Encoding UTF-8 + BOM, byte non-UTF-8, auto-deteksi `,`/`;`, urutan kolom bebas, kutip rusak, & Content-Type', async (t) => {
    if (dbGuard(t)) return;
    const iso = await createIsolatedCatalogTenant('enc');

    // 1. Ekspor wajib diawali BOM UTF-8 (EF BB BF) & memakai CRLF.
    const exp = await getExport('menu', iso.owner.auth, '?delimiter=semicolon');
    assert.equal(exp.status, 200);
    assert.deepEqual([...exp.buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'ekspor wajib UTF-8 BOM');
    assert.ok(exp.text.includes('\r\n'), 'ekspor wajib CRLF');
    assert.ok(exp.text.split('\r\n')[0].includes(';'), 'pemisah semicolon wajib dipakai');

    // 2. Impor tanpa BOM + LF + header huruf besar urutan dibalik + pemisah `;` + Unicode sah → 200.
    const reordered =
      'STATUS;BASE_PRICE;VARIANT;PRODUCT;CATEGORY;SKU;IS_DEFAULT_VARIANT;TAXABLE;REQUIRES_PREPARATION;MODIFIER_GROUPS;SORT_ORDER\n' +
      'active;28.000;Iced;Café Crème;Kopi;;ya;ya;ya;;1\n';
    const okRe = await postImport('menu', iso.owner.auth, reordered, {
      contentType: 'text/csv; charset=utf-8',
    });
    assert.equal(okRe.status, 200, okRe.text);
    assert.equal(okRe.json.applied, true);
    assert.equal(okRe.json.summary.created, 1);

    // 3. Byte bukan UTF-8 (UTF-16 LE BOM, Latin-1 0xE9, overlong 0xC0 0xAF) → 400 CSV_HEADER_INVALID.
    for (const buf of [
      Buffer.from([0xff, 0xfe, 0x73, 0x00, 0x6b, 0x00]),
      Buffer.from([0x73, 0x6b, 0x75, 0x2c, 0xe9, 0x0a]),
      Buffer.from([0xc0, 0xaf, 0x0a]),
    ]) {
      const r = await postImport('menu', iso.owner.auth, buf);
      assertApiError(r, 400, 'CSV_HEADER_INVALID');
    }

    // 4. Kosong, BOM saja, header kurang/ganda/asing, kutip tak tertutup di header → 400 CSV_HEADER_INVALID.
    for (const bad of [
      '',
      '\uFEFF',
      'sku,category,product\r\n',
      `${MENU_HEADER},extra_col\r\n`,
      `${MENU_HEADER.replace('status', 'sku')}\r\n`,
      `"sku,category\r\n`,
    ]) {
      assertApiError(await postImport('menu', iso.owner.auth, bad), 400, 'CSV_HEADER_INVALID');
    }

    // 5. Kutip tak tertutup & kutip liar di baris data → 422 ROW_MALFORMED.
    for (const badRow of [
      `${MENU_HEADER}\r\n,Kopi,"Latte tak tutup,Reg,20000,ya,ya,ya,,1,active\r\n`,
      `${MENU_HEADER}\r\n,Kopi,Lat"te,Reg,20000,ya,ya,ya,,1,active\r\n`,
    ]) {
      const r = await postImport('menu', iso.owner.auth, badRow);
      assertApiError(r, 422, 'CSV_INVALID');
      assert.deepEqual(r.json.details.errors, [{ row: 2, column: 'row', code: 'ROW_MALFORMED' }]);
    }

    // 6. Content-Type selain text/csv (JSON, text/plain, tanpa Content-Type) → 400 VALIDATION.
    for (const [ct, body] of [
      ['application/json', JSON.stringify({ csv: MENU_HEADER })],
      ['text/plain', `${MENU_HEADER}\r\n`],
      [null, Buffer.from(`${MENU_HEADER}\r\n`)],
    ]) {
      assertApiError(
        await postImport('menu', iso.owner.auth, body, { contentType: ct }),
        400,
        'VALIDATION',
      );
    }
  });
});

describe('5. Berkas besar, batas baris, kolom berlebih, & tahan DoS (tanpa 500/OOM)', () => {
  test('Batas ukuran >1 MiB (Content-Length auth/unauth & chunked), tepat 2.000 vs 2.001 baris (413)', async (t) => {
    if (dbGuard(t)) return;
    const iso = await createIsolatedCatalogTenant('size');

    // 1. >1 MiB (1_048_577 byte) via Content-Length (auth & unauth) → 413 CSV_TOO_LARGE.
    const over1M = Buffer.alloc(CSV_MAX_BYTES + 1, 0x61);
    assertApiError(
      await postLargeHttp('menu', iso.owner.auth, [over1M], { contentLength: over1M.byteLength }),
      413,
      'CSV_TOO_LARGE',
    );
    assertApiError(
      await postLargeHttp('modifier', iso.owner.auth, [over1M], {
        contentLength: over1M.byteLength,
      }),
      413,
      'CSV_TOO_LARGE',
    );
    assertApiError(
      await postLargeHttp('menu', undefined, [over1M], { contentLength: over1M.byteLength }),
      413,
      'CSV_TOO_LARGE',
    );

    // 2. >1 MiB via Transfer-Encoding: chunked (tanpa Content-Length) → 413 CSV_TOO_LARGE tanpa hang.
    const rChunked = await postLargeHttp('menu', iso.owner.auth, [
      Buffer.alloc(600_000, 0x61),
      Buffer.alloc(600_000, 0x62),
    ]);
    assertApiError(rChunked, 413, 'CSV_TOO_LARGE');

    // 3. Tepat 2.000 baris data (<1 MiB) dryRun → 200 OK; 2.001 baris data → 413 CSV_TOO_LARGE.
    const makeRows = (n) =>
      `${MENU_HEADER}\r\n${Array.from(
        { length: n },
        (_, i) => `,Kopi,P${i},V,10000,ya,ya,ya,,1,active`,
      ).join('\r\n')}\r\n`;
    const body2000 = makeRows(CSV_MAX_ROWS);
    assert.ok(Buffer.byteLength(body2000) <= CSV_MAX_BYTES);
    const ok2000 = await postImport('menu', iso.owner.auth, body2000, { qs: '?dryRun=true' });
    assert.equal(ok2000.status, 200, ok2000.text);
    assert.equal(ok2000.json.summary.created, CSV_MAX_ROWS);

    const body2001 = makeRows(CSV_MAX_ROWS + 1);
    assert.ok(Buffer.byteLength(body2001) <= CSV_MAX_BYTES);
    assertApiError(await postImport('menu', iso.owner.auth, body2001), 413, 'CSV_TOO_LARGE');

    const modRows2001 = `${MOD_HEADER}\r\n${`,G,0,1,1,1,,O,0,tidak,1,active\r\n`.repeat(CSV_MAX_ROWS + 1)}`;
    assertApiError(await postImport('modifier', iso.owner.auth, modRows2001), 413, 'CSV_TOO_LARGE');
  });

  test('Kolom berlebih/kurang (termasuk 500 ribu koma <1 MiB) & pemangkasan galat ≤100 tanpa 500/OOM', async (t) => {
    if (dbGuard(t)) return;
    const iso = await createIsolatedCatalogTenant('cols');

    // 1. Baris data kelebihan & kekurangan kolom → 422 ROW_MALFORMED.
    const extraCol = `${MENU_HEADER}\r\n,Kopi,Latte,Reg,20000,ya,ya,ya,,1,active,EXTRA\r\n`;
    const shortCol = `${MENU_HEADER}\r\n,Kopi,Latte,Reg,20000\r\n`;
    for (const csv of [extraCol, shortCol]) {
      const r = await postImport('menu', iso.owner.auth, csv);
      assertApiError(r, 422, 'CSV_INVALID');
      assert.deepEqual(r.json.details.errors, [{ row: 2, column: 'row', code: 'ROW_MALFORMED' }]);
    }

    // 2. 500.000 koma dalam satu baris data & satu baris header (<1 MiB) → cepat tanpa 500/OOM.
    const t0 = Date.now();
    const rBigRow = await postImport(
      'menu',
      iso.owner.auth,
      `${MENU_HEADER}\r\n${','.repeat(500_000)}\r\n`,
    );
    // Baris yang semua selnya kosong (sisa Excel `;;;;`) dilewati parser → 200 tanpa tulisan.
    assert.equal(rBigRow.status, 200, rBigRow.text);
    assert.deepEqual(rBigRow.json, {
      applied: false,
      summary: { created: 0, updated: 0, archived: 0, unchanged: 0 },
    });
    const rBigRowFilled = await postImport(
      'menu',
      iso.owner.auth,
      `${MENU_HEADER}\r\nx${','.repeat(500_000)}\r\n`,
    );
    assertApiError(rBigRowFilled, 422, 'CSV_INVALID');
    assert.deepEqual(rBigRowFilled.json.details.errors, [
      { row: 2, column: 'row', code: 'ROW_MALFORMED' },
    ]);
    const rBigHdr = await postImport('menu', iso.owner.auth, `${','.repeat(500_000)}\r\n`);
    assertApiError(rBigHdr, 400, 'CSV_HEADER_INVALID');
    assert.ok(Date.now() - t0 < 5_000, 'parser lambat pada 500k koma');

    // 3. 150 baris invalid → 422 CSV_INVALID dibatasi tepat 100 galat (CSV_MAX_ERRORS).
    const manyBad = menuCsv(
      Array.from({ length: 150 }, (_, i) => [
        '',
        'Kopi',
        `Bad${i}`,
        'Reg',
        '-100',
        'ya',
        'ya',
        'ya',
        '',
        '1',
        'active',
      ]),
    );
    const rCap = await postImport('menu', iso.owner.auth, manyBad);
    assertApiError(rCap, 422, 'CSV_INVALID');
    assert.equal(rCap.json.details.errors.length, CSV_MAX_ERRORS);
  });
});

describe('6. Harga Rupiah bigint, aturan modifier (MIN_SELECT_UNSATISFIABLE), dryRun, & idempotensi', () => {
  test('Harga negatif, desimal, float, nol depan, & overflow >RUPIAH_MAX ditolak 422; format Rupiah & batas atas diterima', async (t) => {
    if (dbGuard(t)) return;
    const iso = await createIsolatedCatalogTenant('price');
    const before = tenantStateCounts(iso.tenantId);

    const invalidPrices = [
      '-1',
      '-1000',
      '-0',
      'Rp -500',
      '32.5',
      '32,5',
      '32000.00',
      '32000,00',
      '1e5',
      '1.5e4',
      'NaN',
      'Infinity',
      '01000',
      '00',
      '1000000000000',
      '99999999999999999999',
      'gratis',
      'Rp ',
    ];

    for (const p of invalidPrices) {
      const rMenu = await postImport(
        'menu',
        iso.owner.auth,
        menuCsv([['', 'Kopi', 'Uji Harga', 'Reg', p, 'ya', 'ya', 'ya', '', '1', 'active']]),
      );
      assertApiError(rMenu, 422, 'CSV_INVALID');
      assert.equal(rMenu.json.details.errors[0]?.code, 'PRICE_INVALID', `menu price=${p}`);

      const rMod = await postImport(
        'modifier',
        iso.owner.auth,
        modCsv([['', 'Uji Delta', '0', '1', '1', '1', '', 'Opt', p, 'tidak', '1', 'active']]),
      );
      assertApiError(rMod, 422, 'CSV_INVALID');
      assert.equal(rMod.json.details.errors[0]?.code, 'PRICE_INVALID', `mod price=${p}`);
    }
    assert.deepEqual(tenantStateCounts(iso.tenantId), before);

    // Nilai Rupiah sah (0, pemisah ribuan titik/koma, Rp, & batas atas bigint 999_999_999_999).
    const okPrices = [
      ['Nol', '0', '0'],
      ['Titik', '32.000', '32000'],
      ['Koma', '32,000', '32000'],
      ['RpSpasi', 'Rp 45.000', '45000'],
      ['RpTitik', 'Rp. 125.000', '125000'],
      ['Maks', '999999999999', '999999999999'],
    ];
    const rOk = await postImport(
      'menu',
      iso.owner.auth,
      menuCsv(
        okPrices.map(([name, rawPrice]) => [
          '',
          'Kopi',
          `Harga ${name}`,
          'Reg',
          rawPrice,
          'ya',
          'ya',
          'ya',
          '',
          '1',
          'active',
        ]),
      ),
    );
    assert.equal(rOk.status, 200, rOk.text);
    assert.equal(rOk.json.summary.created, okPrices.length);
    for (const [name, , expected] of okPrices) {
      const stored = q1(
        `select v.base_price::text from catalog.variant v join catalog.product p on p.id = v.product_id
          where v.tenant_id = ${lit(iso.tenantId)} and p.name = ${lit(`Harga ${name}`)}`,
      );
      assert.equal(stored, expected, `nilai bigint DB tidak eksak untuk ${name}`);
    }
  });

  test('Aturan grup modifier (MIN_SELECT_UNSATISFIABLE baru & parsial, DEFAULT_EXCEEDS_MAX, ARCHIVED_DEFAULT, dll.) → 422', async (t) => {
    if (dbGuard(t)) return;
    const iso = await createIsolatedCatalogTenant('modrules');
    const before = tenantStateCounts(iso.tenantId);

    // 1. Grup baru tidak bisa dipenuhi (min 2, max 2, max_qty 1, hanya 1 opsi aktif) — dryRun & real sama.
    const unsatNew = modCsv([
      ['', 'Extra Shot', '2', '2', '1', '1', '', 'Shot', '5000', 'tidak', '1', 'active'],
    ]);
    for (const qs of ['?dryRun=true', '']) {
      const r = await postImport('modifier', iso.owner.auth, unsatNew, { qs });
      assertApiError(r, 422, 'CSV_INVALID');
      assert.deepEqual(r.json.details.errors, [
        { row: 2, column: 'min_select', code: 'MIN_SELECT_UNSATISFIABLE' },
      ]);
    }

    // 2. Grup existing parsial: ubah min_select=2 lalu arsipkan 1 dari 2 opsi → hanya 1 aktif → MIN_SELECT_UNSATISFIABLE.
    const unsatPartial = modCsv([
      [
        iso.grpCode,
        'Susu',
        '2',
        '2',
        '1',
        '1',
        iso.opt2Code,
        'Oat Milk',
        '8000',
        'tidak',
        '2',
        'archived',
      ],
    ]);
    const rPartial = await postImport('modifier', iso.owner.auth, unsatPartial);
    assertApiError(rPartial, 422, 'CSV_INVALID');
    assert.ok(
      rPartial.json.details.errors.some((e) => e.code === 'MIN_SELECT_UNSATISFIABLE'),
      rPartial.text,
    );

    // 3. Pelanggaran aturan BR-02-3 lainnya.
    const ruleCases = [
      ['MIN_GT_MAX', [['', 'G1', '3', '2', '1', '1', '', 'A', '0', 'tidak', '1', 'active']]],
      [
        'MIN_SELECT_INVALID',
        [['', 'G2', '-1', '1', '1', '1', '', 'A', '0', 'tidak', '1', 'active']],
      ],
      [
        'MAX_SELECT_INVALID',
        [['', 'G3', '0', '0', '1', '1', '', 'A', '0', 'tidak', '1', 'active']],
      ],
      ['MAX_QTY_INVALID', [['', 'G4', '0', '2', '11', '1', '', 'A', '0', 'tidak', '1', 'active']]],
      [
        'DEFAULT_EXCEEDS_MAX',
        [
          ['', 'G5', '1', '1', '1', '1', '', 'A', '0', 'ya', '1', 'active'],
          ['', 'G5', '1', '1', '1', '1', '', 'B', '0', 'ya', '2', 'active'],
        ],
      ],
      ['ARCHIVED_DEFAULT', [['', 'G6', '0', '1', '1', '1', '', 'A', '0', 'ya', '1', 'archived']]],
      [
        'GROUP_FIELDS_MISMATCH',
        [
          ['', 'G7', '0', '1', '1', '1', '', 'A', '0', 'tidak', '1', 'active'],
          ['', 'G7', '1', '1', '1', '1', '', 'B', '0', 'tidak', '2', 'active'],
        ],
      ],
      [
        'CODE_NOT_FOUND',
        [['', 'G8', '0', '1', '1', '1', 'OABCDEF', 'A', '0', 'tidak', '1', 'active']],
      ],
    ];
    for (const [expectedCode, rows] of ruleCases) {
      const r = await postImport('modifier', iso.owner.auth, modCsv(rows));
      assertApiError(r, 422, 'CSV_INVALID');
      assert.ok(
        r.json.details.errors.some((e) => e.code === expectedCode),
        `harapkan ${expectedCode}, dapat ${r.text}`,
      );
    }

    // 4. DEFAULT_VARIANT_MULTIPLE parsial pada menu.csv (menabrak default yang tidak disebut di CSV).
    const rMultiDef = await postImport(
      'menu',
      iso.owner.auth,
      menuCsv([
        [
          iso.skuL,
          'Kopi',
          'Latte Uji',
          'Large',
          '36000',
          'ya',
          'ya',
          'ya',
          iso.grpCode,
          '1',
          'active',
        ],
      ]),
    );
    assertApiError(rMultiDef, 422, 'CSV_INVALID');
    assert.deepEqual(rMultiDef.json.details.errors, [
      { row: 2, column: 'is_default_variant', code: 'DEFAULT_VARIANT_MULTIPLE' },
    ]);

    assert.deepEqual(tenantStateCounts(iso.tenantId), before, 'semua 422 tidak boleh menyentuh DB');
  });

  test('dryRun tanpa tulisan, atomisitas 422, & idempotensi impor ulang (0 versi/snapshot/outbox/audit)', async (t) => {
    if (dbGuard(t)) return;
    const iso = await createIsolatedCatalogTenant('idem');
    const before = tenantStateCounts(iso.tenantId);

    // 1. dryRun=true dengan perubahan nyata → 200 applied:false, 0 tulisan DB.
    const changeMenu = menuCsv([
      [
        iso.skuM,
        'Kopi',
        'Latte Uji',
        'Medium',
        '31000',
        'ya',
        'ya',
        'ya',
        iso.grpCode,
        '1',
        'active',
      ],
      ['', 'Teh', 'Matcha', 'Regular', '29000', 'ya', 'ya', 'ya', '', '2', 'active'],
    ]);
    const dry = await postImport('menu', iso.owner.auth, changeMenu, { qs: '?dryRun=true' });
    assert.equal(dry.status, 200, dry.text);
    assert.deepEqual(dry.json, {
      applied: false,
      summary: { created: 1, updated: 1, archived: 0, unchanged: 0 },
    });
    assert.deepEqual(tenantStateCounts(iso.tenantId), before, 'dryRun tidak boleh menulis DB');

    // 2. Atomisitas: 1 baris valid + 1 baris invalid → 422, 0 tulisan DB.
    const mixed = menuCsv([
      [
        iso.skuM,
        'Kopi',
        'Latte Uji',
        'Medium',
        '31000',
        'ya',
        'ya',
        'ya',
        iso.grpCode,
        '1',
        'active',
      ],
      ['', 'Teh', 'Matcha', 'Regular', '29.5', 'ya', 'ya', 'ya', '', '2', 'active'],
    ]);
    assertApiError(await postImport('menu', iso.owner.auth, mixed), 422, 'CSV_INVALID');
    assert.deepEqual(tenantStateCounts(iso.tenantId), before, '422 wajib atomik tanpa tulisan');

    // 3. Terapkan nyata → versi +1 (2 outlet), 2 price_snapshot (harga lama 30000), 2 outbox, audit tercatat.
    const applied = await postImport('menu', iso.owner.auth, changeMenu);
    assert.equal(applied.status, 200, applied.text);
    assert.equal(applied.json.applied, true);
    assert.deepEqual(versionsOf(iso.tenantId), { [iso.outlets[0]]: 2, [iso.outlets[1]]: 2 });
    const afterFirst = tenantStateCounts(iso.tenantId);

    // 4. Ekspor lalu impor ulang apa adanya (menu & modifier) → applied:false, semua unchanged, state DB identik!
    const expM = await getExport('menu', iso.owner.auth);
    const replayM = await postImport('menu', iso.owner.auth, expM.text);
    assert.equal(replayM.status, 200);
    assert.equal(replayM.json.applied, false);
    assert.equal(replayM.json.summary.unchanged, 3);
    assert.deepEqual(
      tenantStateCounts(iso.tenantId),
      afterFirst,
      'impor ulang menu harus idempoten',
    );

    const expG = await getExport('modifier', iso.owner.auth);
    const replayG = await postImport('modifier', iso.owner.auth, expG.text);
    assert.equal(replayG.status, 200);
    assert.equal(replayG.json.applied, false);
    assert.equal(replayG.json.summary.unchanged, 2);
    assert.deepEqual(
      tenantStateCounts(iso.tenantId),
      afterFirst,
      'impor ulang modifier harus idempoten',
    );
  });
});

describe('7. Audit append-only, konkurensi impor paralel, & RLS langsung role app', () => {
  test('Audit ubah harga (variant & modifier_option + sha256) serta imutabilitas & CHECK DB role app', async (t) => {
    if (appDbGuard(t)) return;
    const iso = await createIsolatedCatalogTenant('audit');

    const menuBody = menuCsv([
      [
        iso.skuM,
        'Kopi',
        'Latte Uji',
        'Medium',
        '33000',
        'ya',
        'ya',
        'ya',
        iso.grpCode,
        '1',
        'active',
      ],
    ]);
    const expectedMenuSha = createHash('sha256').update(menuBody).digest('hex');
    const rMenu = await postImport('menu', iso.owner.auth, menuBody);
    assert.equal(rMenu.status, 200, rMenu.text);

    const varAudit = JSON.parse(
      q1(
        `select json_build_object(
           'actorUserId', actor_user_id, 'entityId', entity_id, 'before', before, 'after', after
         )::text
           from platform.audit_log
          where tenant_id = ${lit(iso.tenantId)} and action = 'catalog.variant.update'
          order by id desc limit 1`,
      ),
    );
    assert.equal(varAudit.actorUserId, iso.userId);
    assert.equal(varAudit.entityId, iso.varM);
    assert.equal(varAudit.before.basePrice, 30000);
    assert.equal(varAudit.after.basePrice, 33000);

    const impAudit = JSON.parse(
      q1(
        `select after::text from platform.audit_log
          where tenant_id = ${lit(iso.tenantId)} and action = 'catalog.import'
          order by id desc limit 1`,
      ),
    );
    assert.equal(impAudit.kind, 'menu');
    assert.equal(impAudit.sha256, expectedMenuSha);

    const modBody = modCsv([
      [
        iso.grpCode,
        'Susu',
        '1',
        '1',
        '1',
        '1',
        iso.opt2Code,
        'Oat Milk',
        '9500',
        'tidak',
        '2',
        'active',
      ],
    ]);
    const rMod = await postImport('modifier', iso.owner.auth, modBody);
    assert.equal(rMod.status, 200, rMod.text);
    const optAudit = JSON.parse(
      q1(
        `select json_build_object('before', before, 'after', after)::text
           from platform.audit_log
          where tenant_id = ${lit(iso.tenantId)} and action = 'catalog.modifier_option.update'
          order by id desc limit 1`,
      ),
    );
    assert.equal(optAudit.before.priceDelta, 8000);
    assert.equal(optAudit.after.priceDelta, 9500);

    // Imutabilitas role `app`: UPDATE/DELETE pada audit_log & price_snapshot → permission denied.
    for (const sqlStmt of [
      `update platform.audit_log set action = 'tampered' where tenant_id = ${lit(iso.tenantId)}`,
      `delete from platform.audit_log where tenant_id = ${lit(iso.tenantId)}`,
      `update catalog.price_snapshot set catalog_version = 99 where tenant_id = ${lit(iso.tenantId)}`,
      `delete from catalog.price_snapshot where tenant_id = ${lit(iso.tenantId)}`,
      `delete from catalog.category where id = ${lit(iso.catId)}`,
      `delete from catalog.product where id = ${lit(iso.prodId)}`,
      `delete from catalog.variant where id = ${lit(iso.varM)}`,
      `delete from catalog.modifier_group where id = ${lit(iso.grpId)}`,
      `delete from catalog.modifier_option where id = ${lit(iso.opt1Id)}`,
      `delete from catalog.product_modifier_group where product_id = ${lit(iso.prodId)}`,
      `delete from catalog.catalog_version where tenant_id = ${lit(iso.tenantId)}`,
    ]) {
      assert.match(
        qAppErr(sqlStmt, iso.tenantId) ?? '',
        /permission denied/i,
        `app seharusnya ditolak: ${sqlStmt}`,
      );
    }

    // CHECK DB pada Rupiah menolak nilai negatif & > 999_999_999_999.
    assert.match(
      qAppErr(
        `update catalog.variant set base_price = -1 where id = ${lit(iso.varM)}`,
        iso.tenantId,
      ) ?? '',
      /variant_base_price_ck|check constraint/i,
    );
    assert.match(
      qAppErr(
        `update catalog.modifier_option set price_delta = 1000000000000 where id = ${lit(iso.opt2Id)}`,
        iso.tenantId,
      ) ?? '',
      /modifier_option_price_delta_ck|check constraint/i,
    );
  });

  test('Impor paralel balapan: advisory lock deterministik, 2× paralel berbeda (0 lost update), & 2× paralel identik', async (t) => {
    if (dbGuard(t)) return;
    const iso = await createIsolatedCatalogTenant('race');

    // 1. Deterministik: tahan advisory lock `catalog.write:<tenant>`, konfirmasi API tertahan, lalu lepas.
    const lock = await holdLock(
      `select pg_advisory_xact_lock(hashtextextended('catalog.write:' || ${lit(iso.tenantId)}, 0))`,
    );
    let released = false;
    let rLocked;
    try {
      const pending = postImport(
        'menu',
        iso.owner.auth,
        menuCsv([
          [
            iso.skuM,
            'Kopi',
            'Latte Uji',
            'Medium',
            '31000',
            'ya',
            'ya',
            'ya',
            iso.grpCode,
            '1',
            'active',
          ],
        ]),
      );
      await waitAppBlocked(1);
      released = true;
      await lock.release();
      rLocked = await pending;
    } finally {
      if (!released) await lock.release();
    }
    assert.equal(rLocked.status, 200, rLocked.text);
    assert.equal(rLocked.json.applied, true);
    assert.deepEqual(versionsOf(iso.tenantId), { [iso.outlets[0]]: 2, [iso.outlets[1]]: 2 });

    // 2. Balapan 2 impor paralel berbeda (menu ubah skuL || modifier ubah opt2) → keduanya 200, versi +2, 0 lost update.
    const [r1, r2] = await Promise.all([
      postImport(
        'menu',
        iso.owner.auth,
        menuCsv([
          [
            iso.skuL,
            'Kopi',
            'Latte Uji',
            'Large',
            '39000',
            'tidak',
            'ya',
            'ya',
            iso.grpCode,
            '1',
            'active',
          ],
        ]),
      ),
      postImport(
        'modifier',
        iso.owner.auth,
        modCsv([
          [
            iso.grpCode,
            'Susu',
            '1',
            '1',
            '1',
            '1',
            iso.opt2Code,
            'Oat Milk',
            '9000',
            'tidak',
            '2',
            'active',
          ],
        ]),
      ),
    ]);
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r2.status, 200, r2.text);
    assert.equal(r1.json.applied, true);
    assert.equal(r2.json.applied, true);
    assert.deepEqual(versionsOf(iso.tenantId), { [iso.outlets[0]]: 4, [iso.outlets[1]]: 4 });
    assert.equal(q1(`select base_price from catalog.variant where id = ${lit(iso.varL)}`), '39000');
    assert.equal(
      q1(`select price_delta from catalog.modifier_option where id = ${lit(iso.opt2Id)}`),
      '9000',
    );
    assert.equal(
      Number(
        q1(`select count(*) from catalog.price_snapshot where tenant_id = ${lit(iso.tenantId)}`),
      ),
      6, // 3 bump × 2 outlet
    );

    // 3. Balapan 2 impor paralel IDENTIK (harga sama) → tepat 1 applied:true, 1 applied:false, versi hanya +1.
    const sameCsv = menuCsv([
      [
        iso.skuM,
        'Kopi',
        'Latte Uji',
        'Medium',
        '34000',
        'ya',
        'ya',
        'ya',
        iso.grpCode,
        '1',
        'active',
      ],
    ]);
    const [d1, d2] = await Promise.all([
      postImport('menu', iso.owner.auth, sameCsv),
      postImport('menu', iso.owner.auth, sameCsv),
    ]);
    assert.equal(d1.status, 200, d1.text);
    assert.equal(d2.status, 200, d2.text);
    assert.deepEqual([d1.json.applied, d2.json.applied].sort(), [false, true]);
    assert.deepEqual(versionsOf(iso.tenantId), { [iso.outlets[0]]: 5, [iso.outlets[1]]: 5 });
  });

  test('RLS langsung sebagai role app (NOBYPASSRLS) pada 8 tabel catalog.* & platform.audit_log', async (t) => {
    if (appDbGuard(t)) return;

    const [rolSuper, rolBypass] = q(
      "select rolsuper, rolbypassrls from pg_roles where rolname = 'app'",
    )[0];
    assert.equal(rolSuper, 'f', 'role app tidak boleh superuser');
    assert.equal(rolBypass, 'f', 'role app tidak boleh BYPASSRLS');

    const isoA = await createIsolatedCatalogTenant('rls-a');
    const isoB = await createIsolatedCatalogTenant('rls-b');

    // Picu catalog_version, price_snapshot, & audit_log di kedua tenant lewat impor nyata.
    assert.equal(
      (
        await postImport(
          'menu',
          isoA.owner.auth,
          menuCsv([
            [
              isoA.skuM,
              'Kopi',
              'Latte Uji',
              'Medium',
              '31000',
              'ya',
              'ya',
              'ya',
              isoA.grpCode,
              '1',
              'active',
            ],
          ]),
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await postImport(
          'menu',
          isoB.owner.auth,
          menuCsv([
            [
              isoB.skuM,
              'Kopi',
              'Latte Uji',
              'Medium',
              '31000',
              'ya',
              'ya',
              'ya',
              isoB.grpCode,
              '1',
              'active',
            ],
          ]),
        )
      ).status,
      200,
    );

    const tables = [
      'catalog.category',
      'catalog.product',
      'catalog.variant',
      'catalog.catalog_version',
      'catalog.modifier_group',
      'catalog.modifier_option',
      'catalog.product_modifier_group',
      'catalog.price_snapshot',
      'platform.audit_log',
    ];
    for (const tbl of tables) {
      assert.equal(qApp(`select count(*) from ${tbl}`)[0]?.[0], '0', `${tbl} bocor tanpa tenant`);
      assert.equal(
        qApp(`select count(*) from ${tbl}`, ZERO_UUID)[0]?.[0],
        '0',
        `${tbl} bocor pada UUID nol`,
      );
      assert.ok(
        Number(
          qApp(
            `select count(*) from ${tbl} where tenant_id = ${lit(isoA.tenantId)}`,
            isoA.tenantId,
          )[0]?.[0],
        ) > 0,
        `${tbl} kosong di konteks A`,
      );
      assert.equal(
        qApp(
          `select count(*) from ${tbl} where tenant_id = ${lit(isoB.tenantId)}`,
          isoA.tenantId,
        )[0]?.[0],
        '0',
        `${tbl} bocor baris B di konteks A`,
      );
      assert.equal(
        qApp(
          `select count(*) from ${tbl} where tenant_id = ${lit(isoA.tenantId)}`,
          isoB.tenantId,
        )[0]?.[0],
        '0',
        `${tbl} bocor baris A di konteks B`,
      );
    }

    // Cross-tenant UPDATE dari konteks A menarget baris B → 0 baris berubah.
    qApp(`update catalog.variant set base_price = 1 where id = ${lit(isoB.varM)}`, isoA.tenantId);
    qApp(
      `update catalog.modifier_option set price_delta = 1 where id = ${lit(isoB.opt2Id)}`,
      isoA.tenantId,
    );
    assert.equal(
      q1(`select base_price from catalog.variant where id = ${lit(isoB.varM)}`),
      '31000',
    );
    assert.equal(
      q1(`select price_delta from catalog.modifier_option where id = ${lit(isoB.opt2Id)}`),
      '8000',
    );

    // Cross-tenant INSERT dari konteks A dengan tenant_id = B → ditolak RLS WITH CHECK.
    for (const sqlStmt of [
      `insert into catalog.category (id, tenant_id, name) values (${lit(uuidv7())}, ${lit(isoB.tenantId)}, 'Cross')`,
      `insert into catalog.modifier_group (id, tenant_id, code, name) values (${lit(uuidv7())}, ${lit(isoB.tenantId)}, 'GCROSS1', 'Cross')`,
      `insert into catalog.price_snapshot (id, tenant_id, outlet_id, catalog_version, prices) values (${lit(uuidv7())}, ${lit(isoB.tenantId)}, ${lit(isoB.outlets[0])}, 99, '{}'::jsonb)`,
      `insert into platform.audit_log (id, tenant_id, action, result, entity_type, entity_id) values (${lit(uuidv7())}, ${lit(isoB.tenantId)}, 'catalog.import', 'ok', 'tenant', ${lit(isoB.tenantId)})`,
    ]) {
      assert.match(
        qAppErr(sqlStmt, isoA.tenantId) ?? '',
        /row-level security policy/i,
        `WITH CHECK gagal menolak: ${sqlStmt}`,
      );
    }

    if (process.env.E2E_API_LOG) {
      const apiLog = readFileSync(process.env.E2E_API_LOG, 'utf8');
      for (const tok of issuedTokens) {
        assert.equal(apiLog.includes(tok), false, 'token sesi tidak boleh bocor ke log API');
      }
    }
  });
});
