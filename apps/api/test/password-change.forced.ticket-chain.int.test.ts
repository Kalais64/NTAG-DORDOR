// CORE_IAM-006 AC1a: ganti sandi mode wajib — rantai tiket (422 → tiket pengganti, tiket lama 401), batas 5 mnt sejak login
// tidak diperpanjang, sukses → sesi + `token_version` 2 + 1 audit. HTTP (Fastify inject), Postgres asli role app + RLS.
import { BackofficeLoginResponseSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  MIN,
  PW,
  ZERO,
  code,
  details,
  phrase,
  provision,
  accountRow,
  grantExpiry,
  audits,
  startPwHarness,
} from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';

const I = E1_IDS;
let x: PwHarness;

beforeAll(async () => {
  x = await startPwHarness();
});
afterAll(async () => {
  await x.stop();
});

describe('password-change.forced.ticket-chain (AC1a)', () => {
  it('422 → tiket pengganti (tiket lama 401), batas 5 mnt tidak diperpanjang, sukses → sesi + token_version 2 + 1 audit', async () => {
    const email = 'owner@kopc.id';
    const { temp, tenantId } = await provision(x, 'KOPC', email, 'Kop Central');
    const t0 = await x.ticket(email, temp);
    const r1 = await x.change({ changeTicket: t0, currentPassword: temp, newPassword: 'kopisusu' });
    expect(code(r1)).toEqual([422, 'PASSWORD_POLICY']);
    expect(details(r1).reasons).toEqual(['too_short']);
    const t1 = details(r1).changeTicket ?? '';
    expect(await grantExpiry(x, t1)).toBe(await grantExpiry(x, t0));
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
    expect(await grantExpiry(x, t2)).toBe(await grantExpiry(x, t0));
    // Menit ke-5 + 1 dtk sejak login: geser `expires_at` rantai (jam DB) seolah 5 mnt 1 dtk berlalu.
    await x.admin.query(
      `update platform.account_login_grant set expires_at = now() - interval '1 second'
        where account_id = (select id from platform.account where email = $1) and consumed_at is null`,
      [email],
    );
    const late = await x.change({ changeTicket: t2, currentPassword: temp, newPassword: phrase() });
    expect(code(late)).toEqual([401, 'UNAUTHENTICATED']);
    expect((await accountRow(x, email)).ver).toBe(1);

    const t3 = await x.ticket(email, temp);
    const pw = `pagi yang cerah ${String(Date.now()).slice(-3)}`;
    const ok = await x.change({ changeTicket: t3, currentPassword: temp, newPassword: pw });
    expect(ok.statusCode).toBe(200);
    const body = BackofficeLoginResponseSchema.parse(ok.json());
    if (body.next !== 'session') throw new Error('bukan sesi');
    expect((await x.tokens.verifyBackofficeAccess(body.accessToken))?.tid).toBe(tenantId);
    const row = await accountRow(x, email);
    expect({ must: row.must, ver: row.ver, changed: row.changed }).toEqual({
      must: false,
      ver: 2,
      changed: true,
    });
    expect(await audits(x, row.id)).toEqual([
      { tenant_id: ZERO, result: 'ok', actor_user_id: null },
    ]);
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
