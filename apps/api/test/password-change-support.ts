// Harness test CORE_IAM-006: app HTTP (Fastify inject) + Postgres asli role app + RLS, jam palsu untuk JWT, seed E1.
// Sandi dibangun saat runtime (tanpa literal berbentuk rahasia di repo).
import { createHash } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiErrorSchema,
  BackofficeLoginResponseSchema,
  BackofficeSessionSchema,
} from '@seduhin/contracts';
import type pg from 'pg';
import { expect } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { hashArgon2id } from '../src/platform/crypto/argon2id.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { cli, validArgs } from './provisioning-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

export const MIN = 60_000;
export const ZERO = '00000000-0000-0000-0000-000000000000';
/** Sandi awal unik per proses test. */
export const PW = `Uji-${uuidv7()}`;
/** Frasa valid 18+ karakter (bukan daftar umum, bukan kata konteks), unik per panggilan. */
export const phrase = () => `teh manis ${uuidv7().slice(-8)}`;

interface Res {
  statusCode: number;
  json(): unknown;
}
export const sha = (t: string) => createHash('sha256').update(t).digest('hex');
export const code = (res: Res) => [res.statusCode, ApiErrorSchema.parse(res.json()).code];
export function details(res: Res): { reasons?: string[]; changeTicket?: string } {
  const e = ApiErrorSchema.parse(res.json());
  return 'details' in e ? (e.details as { reasons?: string[]; changeTicket?: string }) : {};
}

export interface PwHarness {
  h: Harness;
  app: NestFastifyApplication;
  admin: pg.Client;
  tokens: TokenService;
  clock: { t: Date; now(): Date };
  advance(ms: number): void;
  inject(method: 'GET' | 'POST', url: string, payload?: object, auth?: string): Promise<Res>;
  login(email: string, password?: string): Promise<Res>;
  change(body: object, auth?: string): Promise<Res>;
  refresh(refreshToken: string): Promise<Res>;
  /** Akun + keanggotaan aktif (ditulis admin seperti CORE_IAM-005). */
  account(
    email: string,
    members: [tenant: string, user: string][],
    must?: boolean,
  ): Promise<string>;
  /** Login → 403 `PASSWORD_CHANGE_REQUIRED` → `changeTicket`. */
  ticket(email: string, password?: string): Promise<string>;
  /** Login → 200 sesi langsung. */
  session(email: string, password?: string): Promise<{ accessToken: string; refreshToken: string }>;
  setMinLength(value: unknown): Promise<void>;
  stop(): Promise<void>;
}

export async function startPwHarness(): Promise<PwHarness> {
  const clock = {
    t: new Date('2026-12-11T01:00:00.000Z'),
    now() {
      return this.t;
    },
  };
  const h = await startHarness({ seed: false });
  const app = await createApp(appModule(testConfig(h.db.url('app')), { clock }), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  const admin = await h.db.connect('admin');
  const inject = (method: 'GET' | 'POST', url: string, payload?: object, auth?: string) =>
    app
      .getHttpAdapter()
      .getInstance()
      .inject({ method, url, payload, headers: auth ? { authorization: auth } : {} });
  const login = (email: string, password = PW) =>
    inject('POST', '/api/auth/login', { email, password });
  const self: PwHarness = {
    h,
    app,
    admin,
    tokens: app.get(TokenService),
    clock,
    advance(ms) {
      clock.t = new Date(clock.t.getTime() + ms);
    },
    inject,
    login,
    change: (body, auth) => inject('POST', '/api/auth/password/change', body, auth),
    refresh: (refreshToken) => inject('POST', '/api/auth/refresh', { refreshToken }),
    async account(email, members, must = false) {
      const id = uuidv7();
      await admin.query(
        `insert into platform.account (id, email, password_hash, must_change_password)
         values ($1, $2, $3, $4)`,
        [id, email, await hashArgon2id(PW), must],
      );
      for (const [t, u] of members)
        await admin.query(
          `insert into platform.user_tenant_membership (id, tenant_id, account_id, user_id, status)
           values ($1, $2, $3, $4, 'active')`,
          [uuidv7(), t, id, u],
        );
      return id;
    },
    async ticket(email, password = PW) {
      const res = await login(email, password);
      expect(code(res)).toEqual([403, 'PASSWORD_CHANGE_REQUIRED']);
      const t = (details(res) as { changeTicket?: string }).changeTicket;
      if (!t) throw new Error('tanpa changeTicket');
      return t;
    },
    async session(email, password = PW) {
      const res = await login(email, password);
      expect(res.statusCode).toBe(200);
      const body = BackofficeLoginResponseSchema.parse(res.json());
      if (body.next !== 'session') throw new Error('bukan sesi langsung');
      return BackofficeSessionSchema.parse(body);
    },
    async setMinLength(value) {
      await admin.query(
        `update platform.platform_setting set value = $1::jsonb where key = 'auth.password_min_length'`,
        [JSON.stringify(value)],
      );
    },
    async stop() {
      await admin.end();
      await app.close();
      await h.stop();
    },
  };
  return self;
}

/** Tenant baru lewat CLI provisioning (PLATFORM-004) → Owner bersandi sementara (`must_change_password`). */
export async function provision(x: PwHarness, codeArg: string, email: string, name: string) {
  const r = await cli(x.h.tenantDb, { ...validArgs(codeArg, email), name });
  expect(r.exit).toBe(0);
  const temp = r.result?.tempPassword;
  if (typeof temp !== 'string') throw new Error('tanpa sandi sementara');
  return { temp, tenantId: String(r.result?.tenantId) };
}

export async function accountRow(x: PwHarness, email: string) {
  const { rows } = await x.admin.query<{
    id: string;
    must: boolean;
    ver: number;
    hash: string;
    changed: boolean;
  }>(
    `select id, must_change_password as must, token_version as ver, password_hash as hash,
            password_changed_at is not null as changed
       from platform.account where email = $1`,
    [email],
  );
  const r = rows[0];
  if (!r) throw new Error(`akun ${email} tidak ada`);
  return r;
}

/** `expires_at` baris grant di balik tiket (jam DB). */
export async function grantExpiry(x: PwHarness, ticket: string): Promise<string> {
  const c = await x.tokens.verifyLoginTicket(ticket);
  const { rows } = await x.admin.query<{ e: string }>(
    'select expires_at::text as e from platform.account_login_grant where id = $1',
    [c?.jti],
  );
  return rows[0]?.e ?? '';
}

/** Baris audit `account.password_change` untuk akun (urut waktu), dibaca admin. */
export const audits = async (x: PwHarness, accountId: string) =>
  (
    await x.admin.query<{ tenant_id: string; result: string; actor_user_id: string | null }>(
      `select tenant_id, result::text, actor_user_id from platform.audit_log
        where action = 'account.password_change' and entity_id = $1 order by occurred_at`,
      [accountId],
    )
  ).rows;
