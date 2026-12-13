// CORE_IAM-007 AC3: staff.pin-reset, staff.disable, staff.revoke-race. Reset PIN mengosongkan 5 kolom PIN + mencabut sesi
// `pos_pin`; nonaktifkan mencabut semua sesi. Balapan dengan refresh 2 family (K1, K2): tanpa deadlock/timeout, refresh
// yang kalah 401, tidak ada sesi Sari yang masih `active`.
import { RefreshResponseSchema } from '@seduhin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  I,
  auditsOf,
  refreshTokenOf,
  rina,
  sessionStatuses,
  startStaffHarness,
} from './staff-support.js';
import type { Res, StaffHarness } from './staff-support.js';

const ROUNDS = 20;
const PIN = '482915';
const Sari = I.user.Sari;
let x: StaffHarness;
beforeAll(async () => {
  x = await startStaffHarness();
});
afterAll(async () => {
  await x.stop();
});

const setPin = () => x.call(rina, 'PUT', `/iam/staff/${Sari}/pin`, { pin: PIN });
const disable = () => x.call(rina, 'PATCH', `/iam/staff/${Sari}`, { status: 'disabled' });
const reactivate = () =>
  x.admin.query(`update iam."user" set status = 'active' where id = $1`, [Sari]);
const pinCols = async () =>
  (
    await x.admin.query<Record<string, unknown>>(
      `select pin_failed_count, pin_locked_until, pin_consecutive_failures, pin_blocked_at, pin_reset_required
         from iam."user" where id = $1`,
      [Sari],
    )
  ).rows[0];
async function login(pin = PIN, device = x.dev.K1): Promise<Res> {
  const res = await x.pinLogin(Sari, pin, device);
  expect(res.statusCode).toBe(200);
  return res;
}
/** Refresh yang menang (200) → token hasil rotasinya dicoba lagi; yang kalah sudah 401. */
async function afterWin(r: Res, device: string): Promise<number> {
  if (r.statusCode !== 200) return r.statusCode;
  const next = RefreshResponseSchema.parse(r.json()).refreshToken;
  return (await x.refresh(next, device)).statusCode;
}

describe('staff.pin-reset (AC3)', () => {
  it('Sari blocked + wajib reset, punya sesi PIN di K1 → 5 kolom kosong, sesi pos_pin dicabut, audit, PIN baru bisa', async () => {
    const old = refreshTokenOf(await login('111111'));
    await x.admin.query(
      `update iam."user" set pin_failed_count = 3, pin_consecutive_failures = 10, pin_blocked_at = now(),
              pin_locked_until = now() + interval '5 minutes', pin_reset_required = true where id = $1`,
      [Sari],
    );
    const list = await x.call(rina, 'GET', '/iam/staff');
    const row = (list.json() as { staff: { id: string; pinStatus: string }[] }).staff.find(
      (s) => s.id === Sari,
    );
    expect(row?.pinStatus).toBe('reset_required');
    expect((await setPin()).statusCode).toBe(204);
    expect(await pinCols()).toEqual({
      pin_failed_count: 0,
      pin_locked_until: null,
      pin_consecutive_failures: 0,
      pin_blocked_at: null,
      pin_reset_required: false,
    });
    expect(await sessionStatuses(x, Sari, 'pos_pin')).not.toContain('active');
    expect((await x.refresh(old)).statusCode).toBe(401);
    const [a] = await auditsOf(x, 'iam.pin.reset');
    expect(a).toMatchObject({ entity_id: Sari, actor_user_id: I.user.Rina });
    expect(a?.before).toEqual({ pinSet: true, pinStatus: 'reset_required' });
    expect(a?.after).toEqual({ pinSet: true, pinStatus: 'normal', revokedSessions: 1 });
    expect(JSON.stringify(a)).not.toMatch(/482915|argon2/);
    await login(PIN);
    expect((await x.pinLogin(Sari, '111111')).statusCode).toBe(401);
  });
});

describe('staff.disable (AC3)', () => {
  it('nonaktif → token lama 401, semua sesi revoked, hilang dari /pos/staff; aktif lagi tidak memulihkan sesi', async () => {
    const res = await login();
    const access = (res.json() as { accessToken: string }).accessToken;
    const bearer = { authorization: `Bearer ${access}` };
    const inject = () =>
      x.app
        .getHttpAdapter()
        .getInstance()
        .inject({ method: 'GET', url: '/api/shifts/current', headers: bearer });
    expect((await inject()).statusCode).not.toBe(401);
    expect((await disable()).statusCode).toBe(200);
    expect((await inject()).statusCode).toBe(401);
    expect((await x.refresh(refreshTokenOf(res))).statusCode).toBe(401);
    expect(await sessionStatuses(x, Sari)).not.toContain('active');
    expect(await x.posStaff()).not.toContain('Sari');
    const upd = await auditsOf(x, 'iam.staff.update');
    expect(upd.at(-1)?.after).toMatchObject({ status: 'disabled' });
    expect(
      (await x.call(rina, 'PATCH', `/iam/staff/${Sari}`, { status: 'active' })).statusCode,
    ).toBe(200);
    expect(await sessionStatuses(x, Sari)).not.toContain('active');
    expect(await x.posStaff()).toContain('Sari');
  });
});

describe('staff.revoke-race (AC3)', () => {
  for (const [name, act] of [
    ['reset PIN', setPin],
    ['nonaktifkan', disable],
  ] as const)
    it(`${name} ‖ refresh K1 & K2 (${String(ROUNDS)}×): tanpa deadlock, kalah 401, tanpa sesi active`, async () => {
      for (let i = 0; i < ROUNDS; i++) {
        await reactivate();
        const f1 = refreshTokenOf(await login(PIN, x.dev.K1));
        const f2 = refreshTokenOf(await login(PIN, x.dev.K2));
        const [run, r1, r2] = await Promise.all([
          act(),
          x.refresh(f1, x.dev.K1),
          x.refresh(f2, x.dev.K2),
        ]);
        expect([200, 204]).toContain(run.statusCode);
        for (const [r, d] of [
          [r1, x.dev.K1],
          [r2, x.dev.K2],
        ] as const) {
          expect([200, 401]).toContain(r.statusCode);
          expect(await afterWin(r, d)).toBe(401);
        }
        expect(await sessionStatuses(x, Sari)).not.toContain('active');
      }
    });
});
