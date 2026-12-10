// Fixture akun backoffice (CORE_IAM-005) untuk test keamanan terhadap API BERJALAN. Bukan file test.
// Akun/keanggotaan/tenant uji ditulis lewat koneksi superuser DB uji LOKAL (`E2E_DB_URL`, lewat `pg-admin.mjs`) karena
// `platform.account` hanya bisa ditulis `sys_fn`/admin. Email + kata sandi dibangkitkan saat runtime (tanpa literal
// rahasia di repo); hash argon2id memakai pustaka `argon2` milik `apps/api` dengan parameter bawaan yang sama dengan
// `hashArgon2id` API (m=64 MiB, t=3, p=4), jadi uji waktu membandingkan biaya hash yang setara.
import { createPrivateKey, randomBytes, sign } from 'node:crypto';
import { createRequire } from 'node:module';

import { b64url, call, uuidv7 } from './e1-client.mjs';
import { lit, q, q1, sha256 } from './pg-admin.mjs';

const argon2 = createRequire(new URL('../../../apps/api/package.json', import.meta.url))('argon2');

export const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
export const LOGIN_FAILED = {
  code: 'LOGIN_FAILED',
  message: 'Email atau kata sandi salah. Setelah beberapa kali gagal, akun dikunci sementara.',
};

export const randomPassword = () => randomBytes(18).toString('base64url');
export const randomEmail = (tag = 'bo') => `qa-${tag}-${randomBytes(5).toString('hex')}@contoh.id`;

/** Tenant uji baru (status bebas) + satu user aktif di dalamnya. */
export function createTenant(status = 'active') {
  const tenantId = uuidv7();
  const userId = uuidv7();
  const code = `QA${randomBytes(3).toString('hex').toUpperCase()}`;
  q(
    `insert into platform.tenant (id, code, name, status) values (${lit(tenantId)}, ${lit(code)}, ${lit(`Brand ${code}`)}, ${lit(status)})`,
  );
  q(
    `insert into iam."user" (id, tenant_id, display_name) values (${lit(userId)}, ${lit(tenantId)}, 'QA Owner ${code}')`,
  );
  return { tenantId, userId, name: `Brand ${code}` };
}

/** User aktif baru di tenant seed (tanpa peran outlet) — untuk test yang mengubah status user. */
export function createUser(tenantId, name = 'QA BO') {
  const userId = uuidv7();
  q(
    `insert into iam."user" (id, tenant_id, display_name) values (${lit(userId)}, ${lit(tenantId)}, ${lit(name)})`,
  );
  return userId;
}

/**
 * Akun global + keanggotaan aktif. `members`: [[tenantId, userId], …].
 * @returns {Promise<{ id: string, email: string, password: string }>}
 */
export async function createAccount(members, { status = 'active', must = false, tag } = {}) {
  const id = uuidv7();
  const email = randomEmail(tag);
  const password = randomPassword();
  const hash = await argon2.hash(password, { type: argon2.argon2id });
  q(
    `insert into platform.account (id, email, password_hash, must_change_password, status)
     values (${lit(id)}, ${lit(email)}, ${lit(hash)}, ${String(must)}, ${lit(status)})`,
  );
  for (const [tenantId, userId] of members)
    q(
      `insert into platform.user_tenant_membership (id, tenant_id, account_id, user_id, status)
       values (${lit(uuidv7())}, ${lit(tenantId)}, ${lit(id)}, ${lit(userId)}, 'active')`,
    );
  return { id, email, password };
}

/** Ganti hash sandi akun dengan argon2id atas `password` apa adanya (tanpa normalisasi — untuk uji NFC/NFD). */
export async function setAccountPassword(id, password) {
  const hash = await argon2.hash(password, { type: argon2.argon2id });
  q(`update platform.account set password_hash = ${lit(hash)} where id = ${lit(id)}`);
}

export const accountRow = (id) =>
  q(
    `select failed_login_count, coalesce(login_locked_until::text, ''), token_version, status
       from platform.account where id = ${lit(id)}`,
  )[0];
export const resetFailures = (id) =>
  q(
    `update platform.account set failed_login_count = 0, login_locked_until = null where id = ${lit(id)}`,
  );
export const lockAccount = (id, interval = '15 minutes') =>
  q(
    `update platform.account set login_locked_until = now() + interval ${lit(interval)} where id = ${lit(id)}`,
  );
export const bumpTokenVersion = (id) =>
  q(`update platform.account set token_version = token_version + 1 where id = ${lit(id)}`);
export const passwordLockedAudits = (accountId) =>
  Number(
    q1(
      `select count(*) from platform.audit_log where action = 'auth.password_locked' and entity_id = ${lit(accountId)}`,
    ),
  );

export const boLogin = (email, password) =>
  call('POST', '/auth/login', { body: { email, password } });
export const selectTenant = (loginTicket, extra = {}) =>
  call('POST', '/auth/select-tenant', { body: { loginTicket, ...extra } });
export const boRefresh = (refreshToken) =>
  call('POST', '/auth/refresh', { body: { refreshToken } });
export const boLogout = (refreshToken) => call('POST', '/auth/logout', { body: { refreshToken } });
export const boMe = (accessToken, headers = {}) =>
  call('GET', '/bo/me', { auth: `Bearer ${accessToken}`, headers });

/** Login sukses dengan tepat satu keanggotaan → `{ accessToken, refreshToken, … }`. */
export async function boSession(acc) {
  const r = await boLogin(acc.email, acc.password);
  if (r.status !== 200 || r.json?.next !== 'session')
    throw new Error(
      `login backoffice gagal: HTTP ${String(r.status)} ${r.json?.code ?? r.json?.next}`,
    );
  return r.json;
}

/** Baris `iam.auth_session` berdasarkan refresh token mentah (dicocokkan lewat SHA-256). */
export const boSessionRow = (token) =>
  q(
    `select status, grace_used, family_id, kind, coalesce(device_id::text, ''), account_id, account_token_version
       from iam.auth_session where refresh_token_hash = ${lit(sha256(token))}`,
  )[0];

/** Semua status baris dalam satu family sesi (terurut `created_at`). */
export const boFamilyStatuses = (familyId) =>
  q(
    `select status from iam.auth_session where family_id = ${lit(familyId)} order by created_at`,
  ).map((r) => r[0]);

export const setPlatformSetting = (key, value) =>
  q(
    `update platform.platform_setting set value = ${lit(JSON.stringify(value))}::jsonb where key = ${lit(key)}`,
  );

/**
 * Tandatangani JWT EdDSA memakai kunci aktif API uji (`E2E_AUTH_JWT_KEYS`, kunci sementara runtime).
 * Mengembalikan `null` bila env tidak diisi (test yang membutuhkannya di-skip dinamis).
 */
export function signTestJwt(claims, { iat, exp } = {}) {
  const spec = process.env.E2E_AUTH_JWT_KEYS?.split(',')[0]?.trim();
  if (!spec) return null;
  const sep = spec.indexOf(':');
  const kid = spec.slice(0, sep);
  const key = createPrivateKey({
    key: Buffer.from(spec.slice(sep + 1), 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  const now = Math.floor(Date.now() / 1000);
  const body = { ...claims, iat: iat ?? now, ...(exp !== undefined ? { exp } : {}) };
  const input = `${b64url({ alg: 'EdDSA', kid })}.${b64url(body)}`;
  return `${input}.${sign(null, Buffer.from(input), key).toString('base64url')}`;
}
