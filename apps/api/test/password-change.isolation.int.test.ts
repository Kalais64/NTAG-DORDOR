// CORE_IAM-006 AC4: isolasi — hanya akun tiket yang berubah (aid dari tiket bertanda tangan, bukan body), versi usang → STALE
// tanpa perubahan, audit mode wajib ber-UUID nol tidak terlihat dari tenant mana pun. Postgres asli role app + RLS.
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { forSeed } from '../src/platform/tenancy/for-seed.js';
import {
  PW,
  ZERO,
  code,
  phrase,
  accountRow,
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

describe('password-change.isolation (AC4)', () => {
  it('hanya akun tiket yang berubah; body accountId → 400; versi usang → STALE tanpa perubahan; audit nol tak terlihat A', async () => {
    const ex = 'x@kota.id';
    const ey = 'y@kota.id';
    await x.account(ex, [[I.tenant.B, I.userB.Andi]], true);
    await x.account(ey, [[I.tenant.A, I.user.Rina]], true);
    const before = await accountRow(x, ey);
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
    expect(await accountRow(x, ey)).toEqual(before);
    const xr = await accountRow(x, ex);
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
    expect(await accountRow(x, ex)).toEqual(xr);
    expect((await audits(x, xr.id)).map((a) => [a.tenant_id, a.result])).toEqual([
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
