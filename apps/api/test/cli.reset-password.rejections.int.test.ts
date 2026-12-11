// CORE_IAM-008 AC2: penolakan reset — akun bukan anggota tenant konteks (NOT_FOUND, teraudit), akun multi-tenant butuh
// `--multi-tenant-ack`, argumen salah → exit 2 tanpa audit, kode tenant tak dikenal → NOT_FOUND resolver.
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ZERO, accountRow, startPwHarness } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';
import { kopc, reset, resetAudits } from './reset-password-support.js';

const I = E1_IDS;
let x: PwHarness;
let t: { tenantId: string; userId: string };

beforeAll(async () => {
  x = await startPwHarness();
  t = await kopc(x);
});
afterAll(async () => {
  await x.stop();
});

describe('cli.reset-password.rejections (AC2)', () => {
  it('akun anggota A saja direset lewat KOPC → exit 1 NOT_FOUND, audit rejected di KOPC, akun tetap', async () => {
    await x.account('rina@kota.id', [[I.tenant.A, I.user.Rina]]);
    const before = await accountRow(x, 'rina@kota.id');
    const run = await reset(x, 'KOPC', 'rina@kota.id');
    expect([run.exit, run.result]).toEqual([1, { ok: false, code: 'NOT_FOUND' }]);
    expect(await accountRow(x, 'rina@kota.id')).toEqual(before);
    expect(await resetAudits(x, t.tenantId)).toEqual([
      {
        result: 'rejected',
        actor_label: 'platform-cli',
        entity_id: ZERO,
        reason: 'lupa sandi',
        after: { rejectCode: 'NOT_FOUND' },
      },
    ]);
    expect(await resetAudits(x, I.tenant.A)).toEqual([]);
  });

  it('akun anggota A dan KOPC: tanpa ack → MULTI_TENANT_ACCOUNT {otherTenantCount: 1}; dengan ack → ok, multiTenant', async () => {
    const email = 'dua@contoh.id';
    const id = await x.account(email, [
      [I.tenant.A, I.user.Sari],
      [t.tenantId, I.user.Sari],
    ]);
    const before = await accountRow(x, email);
    const no = await reset(x, 'KOPC', email);
    expect([no.exit, no.result]).toEqual([
      1,
      { ok: false, code: 'MULTI_TENANT_ACCOUNT', otherTenantCount: 1 },
    ]);
    expect(await accountRow(x, email)).toEqual(before);

    const yes = await reset(x, 'KOPC', email, { ack: true });
    expect(yes.exit).toBe(0);
    expect((await accountRow(x, email)).ver).toBe(before.ver + 1);
    expect((await resetAudits(x, t.tenantId)).slice(-2)).toEqual([
      expect.objectContaining({
        result: 'rejected',
        entity_id: id,
        after: { rejectCode: 'MULTI_TENANT_ACCOUNT', otherTenantCount: 1 },
      }),
      expect.objectContaining({
        result: 'ok',
        entity_id: id,
        after: {
          userId: I.user.Sari,
          tokenVersion: before.ver + 1,
          multiTenant: true,
          otherTenantCount: 1,
        },
      }),
    ]);
  });

  it('akun nonaktif → NOT_FOUND tanpa perubahan', async () => {
    const email = 'mati@contoh.id';
    await x.account(email, [[t.tenantId, I.user.Bima]]);
    await x.admin.query(`update platform.account set status = 'disabled' where email = $1`, [
      email,
    ]);
    const before = await accountRow(x, email);
    expect((await reset(x, 'KOPC', email)).result).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(await accountRow(x, email)).toEqual(before);
  });

  it('--note "" → exit 2 tanpa audit; --tenant-code TIDAKADA → exit 1 NOT_FOUND (resolver)', async () => {
    const audits = await x.admin.query<{ n: number }>(
      `select count(*)::int as n from platform.audit_log where action = 'account.password_reset'`,
    );
    const empty = await reset(x, 'KOPC', 'baru@contoh.id', { note: '' });
    expect([empty.exit, empty.result]).toEqual([2, undefined]);
    expect(empty.stderr).toContain('note');
    const missing = await reset(x, 'TIDAKADA', 'baru@contoh.id');
    expect([missing.exit, missing.result]).toEqual([1, { ok: false, code: 'NOT_FOUND' }]);
    const after = await x.admin.query<{ n: number }>(
      `select count(*)::int as n from platform.audit_log where action = 'account.password_reset'`,
    );
    expect(after.rows).toEqual(audits.rows);
  });
});
