// CORE_IAM-006 AC1a, AC1b, AC3, AC4: ganti sandi mode wajib (tiket), kebijakan, setelan panjang minimum, isolasi.
// HTTP (Fastify inject), Postgres asli role app + RLS. Waktu DB (`expires_at` grant) digeser dari koneksi admin.
import { Logger } from '@nestjs/common';
import { BackofficeLoginResponseSchema, PasswordPolicyResponseSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { MIN, PW, ZERO, code, details, phrase, startPwHarness } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';
import { cli, validArgs } from './provisioning-support.js';

const I = E1_IDS;
let x: PwHarness;

async function provision(codeArg: string, email: string, name: string) {
  const r = await cli(x.h.tenantDb, { ...validArgs(codeArg, email), name });
  expect(r.exit).toBe(0);
  const temp = r.result?.tempPassword;
  if (typeof temp !== 'string') throw new Error('tanpa sandi sementara');
  return { temp, tenantId: String(r.result?.tenantId) };
}
async function accountRow(email: string) {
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
async function grantExpiry(ticket: string): Promise<string> {
  const c = await x.tokens.verifyLoginTicket(ticket);
  const { rows } = await x.admin.query<{ e: string }>(
    'select expires_at::text as e from platform.account_login_grant where id = $1',
    [c?.jti],
  );
  return rows[0]?.e ?? '';
}
const audits = async (accountId: string) =>
  (
    await x.admin.query<{ tenant_id: string; result: string; actor_user_id: string | null }>(
      `select tenant_id, result::text, actor_user_id from platform.audit_log
        where action = 'account.password_change' and entity_id = $1 order by occurred_at`,
      [accountId],
    )
  ).rows;

beforeAll(async () => {
  x = await startPwHarness();
});
afterAll(async () => {
  await x.stop();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await x.setMinLength(15);
});

describe('password-change.forced.ticket-chain (AC1a)', () => {
  it('422 → tiket pengganti (tiket lama 401), batas 5 mnt tidak diperpanjang, sukses → sesi + token_version 2 + 1 audit', async () => {
    const email = 'owner@kopc.id';
    const { temp, tenantId } = await provision('KOPC', email, 'Kop Central');
    const t0 = await x.ticket(email, temp);
    const r1 = await x.change({ changeTicket: t0, currentPassword: temp, newPassword: 'kopisusu' });
    expect(code(r1)).toEqual([422, 'PASSWORD_POLICY']);
    expect(details(r1).reasons).toEqual(['too_short']);
    const t1 = details(r1).changeTicket ?? '';
    expect(await grantExpiry(t1)).toBe(await grantExpiry(t0));
    const again = await x.change({
      changeTicket: t0,
      currentPassword: temp,
      newPassword: phrase(),
    });
    expect(code(again)).toEqual([401, 'UNAUTHENTICATED']);

    x.advance(4 * MIN);
    const r2 = await x.change({ changeTicket: t1, currentPassword: temp, newPassword: 'kopisusu' });
    expect(code(r2)).toEqual([422, 'PASSWORD_POLICY']);
    const t2 = details(r2).changeTicket ?? '';
    expect(await grantExpiry(t2)).toBe(await grantExpiry(t0));
    // Menit ke-5 + 1 dtk sejak login: geser `expires_at` rantai (jam DB) seolah 5 mnt 1 dtk berlalu.
    await x.admin.query(
      `update platform.account_login_grant set expires_at = now() - interval '1 second'
        where account_id = (select id from platform.account where email = $1) and consumed_at is null`,
      [email],
    );
    const late = await x.change({ changeTicket: t2, currentPassword: temp, newPassword: phrase() });
    expect(code(late)).toEqual([401, 'UNAUTHENTICATED']);
    expect((await accountRow(email)).ver).toBe(1);

    const t3 = await x.ticket(email, temp);
    const pw = `pagi yang cerah ${String(Date.now()).slice(-3)}`;
    const ok = await x.change({ changeTicket: t3, currentPassword: temp, newPassword: pw });
    expect(ok.statusCode).toBe(200);
    const body = BackofficeLoginResponseSchema.parse(ok.json());
    if (body.next !== 'session') throw new Error('bukan sesi');
    expect((await x.tokens.verifyBackofficeAccess(body.accessToken))?.tid).toBe(tenantId);
    const row = await accountRow(email);
    expect({ must: row.must, ver: row.ver, changed: row.changed }).toEqual({
      must: false,
      ver: 2,
      changed: true,
    });
    expect(await audits(row.id)).toEqual([{ tenant_id: ZERO, result: 'ok', actor_user_id: null }]);
    expect(code(await x.login(email, temp))).toEqual([401, 'LOGIN_FAILED']);
    expect((await x.login(email, pw)).statusCode).toBe(200);
    const reuse = await x.change({
      changeTicket: t3,
      currentPassword: temp,
      newPassword: phrase(),
    });
    expect(code(reuse)).toEqual([401, 'UNAUTHENTICATED']);
  });

  it('tiket pilih brand (ber-`tid`) dan JWT lain bukan changeTicket → 401; >1 keanggotaan → select_tenant', async () => {
    const email = 'dua@kota.id';
    await x.account(
      email,
      [
        [I.tenant.A, I.user.Joko],
        [I.tenant.B, I.userB.Dewi],
      ],
      true,
    );
    const t = await x.ticket(email);
    const ok = await x.change({ changeTicket: t, currentPassword: PW, newPassword: phrase() });
    expect(ok.statusCode).toBe(200);
    const body = BackofficeLoginResponseSchema.parse(ok.json());
    if (body.next !== 'select_tenant') throw new Error('bukan pilih brand');
    expect(body.tenants.map((m) => m.tenantId).sort()).toEqual([I.tenant.A, I.tenant.B].sort());
    const withTid = body.tenants[0]?.loginTicket ?? '';
    const bad = await x.change({
      changeTicket: withTid,
      currentPassword: PW,
      newPassword: phrase(),
    });
    expect(code(bad)).toEqual([401, 'UNAUTHENTICATED']);
    // Ditolak sebelum redeem: jti tiket pilih brand tidak ikut terkonsumsi.
    const sel = await x.inject('POST', '/api/auth/select-tenant', { loginTicket: withTid });
    expect(sel.statusCode).toBe(200);
  });
});

describe('password-change.forced.policy (AC1b)', () => {
  it('same_as_current, common (tanpa beda huruf), contains_identity; brand di tengah frasa valid; log tanpa email', async () => {
    const email = 'kopcentral@kopc.id';
    const { temp } = await provision('KOPD', email, 'KOPC');
    const logs: string[] = [];
    for (const m of ['log', 'warn', 'error', 'debug', 'verbose'] as const)
      vi.spyOn(Logger.prototype, m).mockImplementation((...a: unknown[]) => {
        logs.push(JSON.stringify(a));
      });
    let t = await x.ticket(email, temp);
    const expectReject = async (newPassword: string, reasons: string[]) => {
      const r = await x.change({ changeTicket: t, currentPassword: temp, newPassword });
      expect(code(r)).toEqual([422, 'PASSWORD_POLICY']);
      expect(details(r).reasons).toEqual(reasons);
      t = details(r).changeTicket ?? '';
    };
    await expectReject(temp, ['same_as_current']);
    await expectReject('passwordpassword', ['common']);
    await expectReject('PasswordPassword', ['common']);
    await expectReject('123456789012345', ['common']);
    await expectReject('kopcentral12345', ['contains_identity']);
    await expectReject('seduhinseduhin1', ['contains_identity']);
    const ok = await x.change({
      changeTicket: t,
      currentPassword: temp,
      newPassword: 'pagi ini kopc ramai',
    });
    expect(ok.statusCode).toBe(200);
    expect(logs.join('\n')).not.toContain(email);
    expect(logs.join('\n')).not.toContain('kopcentral');
  });
});

describe('password-change.settings (AC3)', () => {
  it('min 20 → 19 ditolak, 20 diterima; di luar rentang → 15; 129 → 400', async () => {
    const email = 'sari@kota.id';
    await x.account(email, [[I.tenant.A, I.user.Sari]], true);
    await x.setMinLength(20);
    const pol = await x.inject('GET', '/api/auth/password-policy');
    expect(PasswordPolicyResponseSchema.parse(pol.json())).toEqual({
      minLength: 20,
      maxLength: 128,
    });
    const t = await x.ticket(email);
    const p19 = 'teh manis dan roti!'; // 19 karakter
    const r = await x.change({ changeTicket: t, currentPassword: PW, newPassword: p19 });
    expect(details(r).reasons).toEqual(['too_short']);
    const ok = await x.change({
      changeTicket: details(r).changeTicket,
      currentPassword: PW,
      newPassword: `${p19}z`,
    });
    expect(ok.statusCode).toBe(200);

    for (const v of [10, 65, 'dua puluh']) {
      await x.setMinLength(v);
      const p = PasswordPolicyResponseSchema.parse(
        (await x.inject('GET', '/api/auth/password-policy')).json(),
      );
      expect(p.minLength).toBe(15);
    }
    await x.admin.query(
      `update platform.account set must_change_password = true where email = $1`,
      [email],
    );
    const t2 = await x.ticket(email, `${p19}z`);
    const long = await x.change({
      changeTicket: t2,
      currentPassword: PW,
      newPassword: `teh ${'manis '.repeat(21)}`.slice(0, 129),
    });
    expect(code(long)).toEqual([400, 'VALIDATION']);
  });

  it('NFC: é tersusun = terurai (1 karakter), huruf lebar penuh tidak setara ASCII', async () => {
    const email = 'bima@kota.id';
    await x.account(email, [[I.tenant.A, I.user.Bima]], true);
    const base = `teh manis ${String(Date.now()).slice(-3)}`; // 13 code point
    let t = await x.ticket(email);
    const short = await x.change({ changeTicket: t, currentPassword: PW, newPassword: `${base}é` });
    expect(details(short).reasons).toEqual(['too_short']); // 14 code point NFC walau 15 unit UTF-16
    t = details(short).changeTicket ?? '';
    const pw = `${base}xé`; // 15 code point setelah NFC
    expect(
      (await x.change({ changeTicket: t, currentPassword: PW, newPassword: pw })).statusCode,
    ).toBe(200);
    expect((await x.login(email, `${base}xé`)).statusCode).toBe(200);
    expect(code(await x.login(email, `ｔ${pw.slice(1)}`))).toEqual([401, 'LOGIN_FAILED']);
  });
});

describe('password-change.isolation (AC4)', () => {
  it('hanya akun tiket yang berubah; body accountId → 400; versi usang → STALE tanpa perubahan; audit nol tak terlihat A', async () => {
    const ex = 'x@kota.id';
    const ey = 'y@kota.id';
    await x.account(ex, [[I.tenant.B, I.userB.Andi]], true);
    await x.account(ey, [[I.tenant.A, I.user.Rina]], true);
    const before = await accountRow(ey);
    const t = await x.ticket(ex);
    const extra = await x.change({
      changeTicket: t,
      currentPassword: PW,
      newPassword: phrase(),
      accountId: before.id,
    });
    expect(code(extra)).toEqual([400, 'VALIDATION']);
    expect(
      (await x.change({ changeTicket: t, currentPassword: PW, newPassword: phrase() })).statusCode,
    ).toBe(200);
    expect(await accountRow(ey)).toEqual(before);
    const xr = await accountRow(ex);
    expect(xr.ver).toBe(2);

    const app = await x.h.db.connect('app');
    try {
      const { rows } = await app.query<{ r: unknown }>(
        'select platform.account_change_password($1, 1, $2) as r',
        [xr.id, '$argon2id$v=19$m=19456,t=2,p=1$aaaa$bbbb'],
      );
      expect(rows[0]?.r).toEqual({ ok: false, code: 'STALE' });
      await expect(
        app.query('select platform.account_change_password($1, 2, $2)', [xr.id, 'bukan-hash']),
      ).rejects.toMatchObject({ code: '22023' });
    } finally {
      await app.end();
    }
    expect(await accountRow(ex)).toEqual(xr);
    expect((await audits(xr.id)).map((a) => [a.tenant_id, a.result])).toEqual([
      [ZERO, 'ok'],
      [ZERO, 'rejected'],
    ]);
    for (const tenant of [I.tenant.A, I.tenant.B]) {
      const seen = await x.h.tenantDb.withTenant(forSeed(tenant), (tx) =>
        tx.execute(
          sql`select count(*)::int as n from platform.audit_log where action = 'account.password_change'`,
        ),
      );
      expect(seen.rows[0]).toEqual({ n: 0 });
    }
  });
});
