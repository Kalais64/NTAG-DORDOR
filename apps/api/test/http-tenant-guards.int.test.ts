// Pagar perilaku drill E3 lewat HTTP (Fastify inject, Postgres asli, role app):
// QA-E3-01 — setelah request selesai, tidak ada koneksi pool app yang membawa konteks sesi (GUC app.*, role,
//   search_path). Menangkap `set_config(…, false)` di mana pun, termasuk di dalam withTenant.
// QA-E3-02 — `tenantId`/`outletId` di body setiap endpoint POST → 400 VALIDATION (bukan 500 / diterima).
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiErrorSchema,
  BackofficeLoginResponseSchema,
  MENU_CSV_COLUMNS,
  MODIFIER_CSV_COLUMNS,
  RefreshTokenSchema,
} from '@seduhin/contracts';
import { E1_IDS, E1_ORDER } from '@seduhin/contracts/fixtures/e1';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { hashArgon2id } from '../src/platform/crypto/argon2id.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { PG_POOL } from '../src/platform/platform.module.js';
import { deviceTokenLines } from '../src/seed/device-tokens.js';
import { e1SeedDevices } from '../src/seed/e1.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const clock = { now: () => new Date('2026-12-02T01:05:00Z') };
const SARI = { tid: I.tenant.A, oid: I.outlet.A_SNP, did: I.device.A_SNP_K1, sub: I.user.Sari };
const RINA = { ...SARI, sub: I.user.Rina };
const DEWI = { tid: I.tenant.B, oid: I.outlet.B_SNP, did: I.deviceB.B_SNP_K1, sub: I.userB.Dewi };

let h: Harness;
let app: NestFastifyApplication;
let tokens: TokenService;
const device: Record<string, string> = {};

type Who = typeof SARI;
const bearer = async (w: Who) => `Bearer ${(await tokens.signAccess({ ...w, ver: 1 })).token}`;
const call = (
  method: 'GET' | 'POST',
  url: string,
  authorization: string,
  payload?: object | string,
  contentType?: string,
) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url,
      payload,
      headers: {
        authorization,
        'idempotency-key': uuidv7(),
        ...(contentType ? { 'content-type': contentType } : {}),
      },
    });

const PIN_LOGIN = { userId: I.user.Sari, pin: '111111' };
/** Refresh token baru (login PIN Sari di K1) untuk satu panggilan refresh/logout. */
const refreshBody = async (): Promise<[auth: string, body: object]> => {
  const auth = `Device ${device.A ?? ''}`;
  const res = await call('POST', '/api/auth/pin', auth, PIN_LOGIN);
  const { refreshToken } = res.json<{ refreshToken: unknown }>();
  return [auth, { refreshToken: RefreshTokenSchema.parse(refreshToken) }];
};

/** CORE_IAM-005: akun anggota A + B → tiket pilih brand A (endpoint publik, tanpa header). */
const BO = { email: 'dua@kota.id', password: 'Sandi-Rahasia-123' };
const selectBody = async (): Promise<[auth: string, body: object]> => {
  const res = await call('POST', '/api/auth/login', '', BO);
  const body = BackofficeLoginResponseSchema.parse(res.json());
  const ticket = body.next === 'select_tenant' ? body.tenants[0]?.loginTicket : undefined;
  return ['', { loginTicket: ticket }];
};

/** CORE_IAM-006: akun anggota A saja; tiap panggilan sah menukar sandi P1 ↔ P2 (ganti sandi sukarela, Bearer backoffice). */
const PWC = { email: 'ganti@kota.id', pw: [`Uji-${uuidv7()}`, `Uji-${uuidv7()}`] as const };
const changeBody = async (): Promise<[auth: string, body: object]> => {
  for (const [cur, next] of [PWC.pw, [...PWC.pw].reverse()]) {
    const res = await call('POST', '/api/auth/login', '', { email: PWC.email, password: cur });
    const body = BackofficeLoginResponseSchema.safeParse(res.json());
    if (body.success && body.data.next === 'session')
      return [`Bearer ${body.data.accessToken}`, { currentPassword: cur, newPassword: next }];
  }
  throw new Error('akun ganti sandi tidak bisa login');
};

/** Satu panggilan sah per endpoint POST (tenant A); test menambah kunci tenant/outlet ke body-nya. */
/** Route berparameter memberi path konkret di elemen ketiga (route di kunci = pola Fastify); elemen keempat = content-type non-JSON. */
type PostCall = [auth: string, body: object | string, path?: string, contentType?: string];
const boRina = async () =>
  `Bearer ${await tokens.signBackofficeAccess({ sub: I.user.Rina, tid: I.tenant.A, aid: uuidv7() })}`;
const POSTS: Record<string, () => Promise<PostCall>> = {
  '/api/auth/pin': () => Promise.resolve([`Device ${device.A ?? ''}`, PIN_LOGIN]),
  '/api/auth/refresh': refreshBody,
  '/api/auth/logout': refreshBody,
  '/api/auth/login': () => Promise.resolve(['', BO]),
  '/api/auth/select-tenant': selectBody,
  '/api/auth/password/change': changeBody,
  // K2: K1 sudah punya shift terbuka (dibuka di awal test pool) → buka lagi di K1 = 409.
  '/api/shifts/open': async () => [
    await bearer({ ...SARI, did: I.device.A_SNP_K2 }),
    { id: uuidv7() },
  ],
  '/api/pos/orders': async () => [await bearer(SARI), E1_ORDER.requestA_SNP],
  // CORE_IAM-002: Rina (Owner, `iam.pin.unlock`) membuka Sari yang tidak terkunci → 200 tanpa perubahan.
  '/api/iam/users/:userId/pin-unlock': async () => [
    await bearer(RINA),
    { reason: 'uji kunci tenant' },
    `/api/iam/users/${I.user.Sari}/pin-unlock`,
  ],
  // CORE_IAM-007: Rina (Owner, Bearer backoffice) menambah kasir SNP; nama unik per panggilan.
  '/api/iam/staff': async () => [
    await boRina(),
    { displayName: `Uji ${uuidv7().slice(-8)}`, roleCode: 'kasir', outlets: [I.outlet.A_SNP] },
  ],
  // CORE_CATALOG-002: Rina (Owner, Bearer backoffice) dry-run impor CSV kosong (header valid) → 200.
  '/api/catalog/import/menu': async () => [
    await boRina(),
    `${MENU_CSV_COLUMNS.join(',')}\r\n`,
    '/api/catalog/import/menu?dryRun=true',
    'text/csv; charset=utf-8',
  ],
  '/api/catalog/import/modifier': async () => [
    await boRina(),
    `${MODIFIER_CSV_COLUMNS.join(',')}\r\n`,
    '/api/catalog/import/modifier?dryRun=true',
    'text/csv; charset=utf-8',
  ],
};

/** Route aplikasi (tanpa HEAD/OPTIONS) dari Fastify: `POST /api/pos/orders`, … */
function routes(): string[] {
  const out = new Set<string>();
  const text = app.getHttpAdapter().getInstance().printRoutes({ commonPrefix: false });
  for (const [, path = '', methods = ''] of text.matchAll(/(\/\S*) \(([^)]+)\)/g))
    for (const m of methods.split(',').map((s) => s.trim()))
      if (m !== 'HEAD' && m !== 'OPTIONS') out.add(`${m} ${path}`);
  return [...out].sort();
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app')), { clock }), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  tokens = app.get(TokenService);
  const admin = await h.db.connect('admin');
  const accountId = uuidv7();
  await admin.query(`insert into platform.account (id, email, password_hash) values ($1, $2, $3)`, [
    accountId,
    BO.email,
    await hashArgon2id(BO.password),
  ]);
  for (const [t, u] of [
    [I.tenant.A, I.user.Rina],
    [I.tenant.B, I.userB.Andi],
  ])
    await admin.query(
      `insert into platform.user_tenant_membership (id, tenant_id, account_id, user_id, status)
       values ($1, $2, $3, $4, 'active')`,
      [uuidv7(), t, accountId, u],
    );
  const pwcId = uuidv7();
  await admin.query(`insert into platform.account (id, email, password_hash) values ($1, $2, $3)`, [
    pwcId,
    PWC.email,
    await hashArgon2id(PWC.pw[0]),
  ]);
  await admin.query(
    `insert into platform.user_tenant_membership (id, tenant_id, account_id, user_id, status)
     values ($1, $2, $3, $4, 'active')`,
    [uuidv7(), I.tenant.A, pwcId, I.user.Sari],
  );
  await admin.end();
  const devices = e1SeedDevices();
  const lines = await deviceTokenLines(tokens, devices);
  const byId = new Map(devices.map((d, i) => [d.deviceId, lines[i]?.split('\t')[1] ?? '']));
  device.A = byId.get(I.device.A_SNP_K1) ?? '';
  device.B = byId.get(I.deviceB.B_SNP_K1) ?? '';
});
afterAll(async () => {
  await app.close();
  await h.stop();
});

describe('QA-E3-01 koneksi pool bersih setelah request', () => {
  it('semua endpoint (tenant A & B, sukses & gagal) → setiap koneksi pool app tanpa GUC tenant, role/search_path asli', async () => {
    for (const w of [SARI, DEWI]) {
      const auth = await bearer(w);
      const dev = `Device ${(w === SARI ? device.A : device.B) ?? ''}`;
      expect((await call('POST', '/api/shifts/open', auth, { id: uuidv7() })).statusCode).toBe(201);
      for (const r of routes()) {
        const [method = 'GET', url = ''] = r.split(' ');
        const useDevice = url === '/api/pos/staff' || url.startsWith('/api/auth/');
        await call(
          method as 'GET' | 'POST',
          url,
          useDevice ? dev : auth,
          method === 'GET' ? undefined : {},
        );
      }
    }
    for (const url of Object.keys(POSTS)) {
      const [auth, body, path, ct] = (await POSTS[url]?.()) ?? ['', {}];
      const status = (await call('POST', path ?? url, auth, body, ct)).statusCode;
      expect({ url, ok: status >= 200 && status < 300 }).toEqual({ url, ok: true });
    }

    const fresh = new pg.Client({ connectionString: h.db.url('app') });
    await fresh.connect();
    const SESSION = `select current_user as role, current_setting('search_path') as search_path,
      coalesce(current_setting('app.tenant_id', true), '') || coalesce(current_setting('app.outlet_id', true), '')
      || coalesce(current_setting('app.user_id', true), '') || coalesce(current_setting('app.device_id', true), '') as guc`;
    const baseline = (await fresh.query(SESSION)).rows[0] as unknown;
    await fresh.end();
    expect(baseline).toEqual({ role: 'app', search_path: expect.any(String) as string, guc: '' });

    const pool = app.get<pg.Pool>(PG_POOL, { strict: false });
    expect(pool.totalCount).toBeGreaterThanOrEqual(1);
    const clients = await Promise.all(
      Array.from({ length: pool.totalCount }, () => pool.connect()),
    );
    try {
      for (const [i, c] of clients.entries())
        expect({ i, session: (await c.query(SESSION)).rows[0] as unknown }).toEqual({
          i,
          session: baseline,
        });
    } finally {
      for (const c of clients) c.release();
    }
  });
});

describe('QA-E3-02 kunci tenant/outlet di body → 400', () => {
  it('daftar POST di test = semua route POST aplikasi (endpoint baru wajib ikut)', () => {
    expect(routes().filter((r) => r.startsWith('POST '))).toEqual(
      Object.keys(POSTS)
        .map((u) => `POST ${u}`)
        .sort(),
    );
  });

  it.each(Object.keys(POSTS))(
    '%s: tenantId/outletId/tenant_id di body → 400 VALIDATION',
    async (url) => {
      for (const key of ['tenantId', 'tenant_id', 'outletId']) {
        const [auth, body, path] = (await POSTS[url]?.()) ?? ['', {}];
        const payload =
          typeof body === 'string' ? { [key]: I.tenant.B } : { ...body, [key]: I.tenant.B };
        const res = await call('POST', path ?? url, auth, payload);
        expect({ url, key, status: res.statusCode }).toEqual({ url, key, status: 400 });
        expect(ApiErrorSchema.parse(res.json()).code).toBe('VALIDATION');
      }
    },
  );

  it.each(['/api/catalog/import/menu', '/api/catalog/import/modifier'])(
    '%s: kolom header CSV tenantId/tenant_id/outletId → 400 CSV_HEADER_INVALID',
    async (url) => {
      for (const key of ['tenantId', 'tenant_id', 'outletId']) {
        const [auth, body, path, ct] = (await POSTS[url]?.()) ?? ['', ''];
        const csvText = typeof body === 'string' ? body : '';
        const csvRes = await call('POST', path ?? url, auth, `${key},${csvText}`, ct);
        expect({ url, key, status: csvRes.statusCode }).toEqual({ url, key, status: 400 });
        expect(ApiErrorSchema.parse(csvRes.json()).code).toBe('CSV_HEADER_INVALID');
      }
    },
  );
});
