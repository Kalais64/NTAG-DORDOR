// CORE_IAM-006 AC1b: kebijakan sandi di mode wajib (same_as_current, common, contains_identity; brand di tengah frasa valid),
// log permintaan tanpa email mentah. HTTP (Fastify inject), Postgres asli role app + RLS.
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { code, details, provision, startPwHarness } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';

let x: PwHarness;

beforeAll(async () => {
  x = await startPwHarness();
});
afterAll(async () => {
  await x.stop();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('password-change.forced.policy (AC1b)', () => {
  it('same_as_current, common (tanpa beda huruf), contains_identity; brand di tengah frasa valid; log tanpa email', async () => {
    const email = 'kopcentral@kopc.id';
    const { temp } = await provision(x, 'KOPD', email, 'KOPC');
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
