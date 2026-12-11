// CORE_IAM-006 AC3: setelan platform `auth.password_min_length` (non-default, di luar rentang → 15), batas 128, NFC (bukan NFKC).
// HTTP (Fastify inject), Postgres asli role app + RLS.
import { PasswordPolicyResponseSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { PW, code, details, startPwHarness } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';

const I = E1_IDS;
let x: PwHarness;

beforeAll(async () => {
  x = await startPwHarness();
});
afterAll(async () => {
  await x.stop();
});
afterEach(async () => {
  await x.setMinLength(15);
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

  it('QA-I006-01: panjang dihitung dari NFC sebelum lowercase (U+0130 8 cp → 422, 128 cp sah → 200)', async () => {
    const email = 'rina@kota.id';
    await x.account(email, [[I.tenant.A, I.user.Rina]], true);
    let t = await x.ticket(email);
    const short8 = `${'\u0130'.repeat(7)}x`;
    const rShort = await x.change({ changeTicket: t, currentPassword: PW, newPassword: short8 });
    expect(code(rShort)).toEqual([422, 'PASSWORD_POLICY']);
    expect(details(rShort).reasons).toEqual(['too_short']);
    t = details(rShort).changeTicket ?? '';
    const valid128 = `${'\u0130'.repeat(5)}${'kopi tubruk '.repeat(10)}abc`;
    expect(Array.from(valid128.normalize('NFC')).length).toBe(128);
    const rMax = await x.change({ changeTicket: t, currentPassword: PW, newPassword: valid128 });
    expect(rMax.statusCode).toBe(200);
    expect((await x.login(email, valid128)).statusCode).toBe(200);
  });
});
