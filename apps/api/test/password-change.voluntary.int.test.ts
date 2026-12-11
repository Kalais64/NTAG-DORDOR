// CORE_IAM-006 AC2 (+ AC4 audit mode sukarela): ganti sandi dengan Bearer backoffice. Sandi saat ini diverifikasi
// seperti login (gagal dihitung), semua family backoffice user di tenant sesi dicabut, sesi baru di tenant yang sama,
// sesi akun di tenant lain mati pada refresh berikutnya. Postgres asli role app + RLS.
import {
  ApiErrorSchema,
  BackofficeLoginResponseSchema,
  BackofficeSessionSchema,
} from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { PW, code, details, phrase, sha, startPwHarness } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';

const I = E1_IDS;
const EMAIL = 'rina@kota.id';
let x: PwHarness;
let accountId = '';

/** Login → pilih brand `tenant` → sesi (family baru). */
async function sessionIn(tenant: string, password = PW) {
  const res = await x.login(EMAIL, password);
  const body = BackofficeLoginResponseSchema.parse(res.json());
  if (body.next !== 'select_tenant') throw new Error('bukan pilih brand');
  const loginTicket = body.tenants.find((t) => t.tenantId === tenant)?.loginTicket;
  const sel = await x.inject('POST', '/api/auth/select-tenant', { loginTicket });
  expect(sel.statusCode).toBe(200);
  return BackofficeSessionSchema.parse(sel.json());
}
async function familyOf(refreshToken: string): Promise<string> {
  const { rows } = await x.admin.query<{ f: string }>(
    'select family_id as f from iam.auth_session where refresh_token_hash = $1',
    [sha(refreshToken)],
  );
  return rows[0]?.f ?? '';
}
async function statuses(family: string): Promise<Set<string>> {
  const { rows } = await x.admin.query<{ s: string }>(
    'select status::text as s from iam.auth_session where family_id = $1',
    [family],
  );
  return new Set(rows.map((r) => r.s));
}
const failedCount = async () =>
  (
    await x.admin.query<{ n: number }>(
      'select failed_login_count as n from platform.account where id = $1',
      [accountId],
    )
  ).rows[0]?.n;

beforeAll(async () => {
  x = await startPwHarness();
  accountId = await x.account(EMAIL, [
    [I.tenant.A, I.user.Rina],
    [I.tenant.B, I.userB.Andi],
  ]);
});
afterAll(async () => {
  await x.stop();
});

describe('password-change.voluntary (AC2)', () => {
  it('tanpa Bearer dan tanpa tiket → 401; 422 kebijakan tanpa changeTicket', async () => {
    const anon = await x.change({ currentPassword: PW, newPassword: phrase() });
    expect(code(anon)).toEqual([401, 'UNAUTHENTICATED']);
    const s = await sessionIn(I.tenant.A);
    const r = await x.change({ currentPassword: PW, newPassword: PW }, `Bearer ${s.accessToken}`);
    expect(code(r)).toEqual([422, 'PASSWORD_POLICY']);
    expect(details(r)).toEqual({ reasons: ['same_as_current'] });
  });

  it('sandi salah → 401 LOGIN_FAILED tanpa details (+1 gagal); benar → sesi baru A, F1/F2 revoked, sesi B mati', async () => {
    const f1 = await sessionIn(I.tenant.A);
    const f2 = await sessionIn(I.tenant.A);
    const fb = await sessionIn(I.tenant.B);
    const bearer = `Bearer ${f1.accessToken}`;
    const n0 = await failedCount();
    const bad = await x.change({ currentPassword: `${PW}-salah`, newPassword: phrase() }, bearer);
    expect(code(bad)).toEqual([401, 'LOGIN_FAILED']);
    expect('details' in ApiErrorSchema.parse(bad.json())).toBe(false);
    expect(await failedCount()).toBe((n0 ?? 0) + 1);

    const pw = phrase();
    const ok = await x.change({ currentPassword: PW, newPassword: pw }, bearer);
    expect(ok.statusCode).toBe(200);
    const body = BackofficeLoginResponseSchema.parse(ok.json());
    if (body.next !== 'session') throw new Error('bukan sesi');
    expect(await x.tokens.verifyBackofficeAccess(body.accessToken)).toMatchObject({
      sub: I.user.Rina,
      tid: I.tenant.A,
      aid: accountId,
    });
    expect(await failedCount()).toBe(0);
    for (const s of [f1, f2]) {
      expect((await x.refresh(s.refreshToken)).statusCode).toBe(401);
      expect(await statuses(await familyOf(s.refreshToken))).toEqual(new Set(['revoked']));
    }
    expect((await x.refresh(fb.refreshToken)).statusCode).toBe(401);
    expect((await x.refresh(body.refreshToken)).statusCode).toBe(200);
    expect(code(await x.login(EMAIL, PW))).toEqual([401, 'LOGIN_FAILED']);
    expect((await x.login(EMAIL, pw)).statusCode).toBe(200);

    // AC4: audit mode sukarela di tenant sesi, aktor = Rina; tidak terlihat dari B.
    const { rows } = await x.admin.query(
      `select tenant_id, actor_user_id, result::text, after->>'mode' as mode from platform.audit_log
        where action = 'account.password_change' and entity_id = $1`,
      [accountId],
    );
    expect(rows).toEqual([
      { tenant_id: I.tenant.A, actor_user_id: I.user.Rina, result: 'ok', mode: 'voluntary' },
    ]);
    const seen = async (tenant: string) =>
      (
        await x.h.tenantDb.withTenant(forSeed(tenant), (tx) =>
          tx.execute(
            sql`select count(*)::int as n from platform.audit_log where action = 'account.password_change'`,
          ),
        )
      ).rows[0];
    expect(await seen(I.tenant.A)).toEqual({ n: 1 });
    expect(await seen(I.tenant.B)).toEqual({ n: 0 });
  });

  it('fungsi di konteks tenant tanpa user sesi anggota akun → STALE, tanpa perubahan', async () => {
    const ver = async () =>
      (
        await x.admin.query<{ v: number }>(
          'select token_version as v from platform.account where id = $1',
          [accountId],
        )
      ).rows[0]?.v;
    const v0 = await ver();
    const call = (tenant: string, userId: string) =>
      x.h.tenantDb.withTenant(forSeed(tenant, { userId }), (tx) =>
        tx.execute(
          sql`select platform.account_change_password(${accountId}::uuid, ${v0}::int,
                '$argon2id$v=19$m=19456,t=2,p=1$aaaa$bbbb') as r`,
        ),
      );
    // Tenant B dengan user A (bukan anggota B), dan tenant A dengan staf lain (Sari).
    expect((await call(I.tenant.B, I.user.Rina)).rows[0]).toEqual({
      r: { ok: false, code: 'STALE' },
    });
    expect((await call(I.tenant.A, I.user.Sari)).rows[0]).toEqual({
      r: { ok: false, code: 'STALE' },
    });
    expect(await ver()).toBe(v0);
  });
});
