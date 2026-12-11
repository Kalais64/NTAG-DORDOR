// CORE_IAM-008 AC3: isolasi tenant — audit reset hanya terlihat di tenant konteks; sesi backoffice akun di tenant lain
// tidak disentuh langsung tetapi refresh-nya 401 (`token_version`); fungsi hanya untuk konteks operator; sandi sementara
// tidak masuk audit maupun stderr. Katalog fungsi/policy: rls-catalog.int.test.ts; pemanggil: tenant-context-sources.test.ts.
import { BackofficeLoginResponseSchema, BackofficeSessionSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hashArgon2id } from '../src/platform/crypto/argon2id.js';
import { startPwHarness } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';
import {
  kopc,
  knownPassword,
  reset,
  sessionStatuses,
  tempOf,
  visibleResetAudits,
} from './reset-password-support.js';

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

/** Panggil fungsi langsung sebagai `app` dengan GUC konteks tertentu (bukan lewat use case). */
async function direct(guc: Record<string, string>): Promise<unknown> {
  const c: pg.Client = await x.h.db.connect('app');
  try {
    await c.query('begin');
    for (const [k, v] of Object.entries(guc))
      await c.query('select set_config($1, $2, true)', [k, v]);
    const hash = await hashArgon2id('uji-langsung');
    return (
      await c.query('select platform.account_reset_password($1, $2, $3, true) as r', [
        'baru@contoh.id',
        hash,
        'uji',
      ])
    ).rows[0];
  } finally {
    await c.query('rollback').catch(() => undefined);
    await c.end();
  }
}

describe('cli.reset-password.tenant-isolation (AC3)', () => {
  it('reset di KOPC: audit hanya terlihat KOPC; sesi A tidak dicabut langsung tetapi refresh-nya 401', async () => {
    const email = 'lintas@contoh.id';
    await x.account(email, [
      [I.tenant.A, I.user.Joko],
      [t.tenantId, I.user.Joko],
    ]);
    const pw = await knownPassword(x, email);
    const login = BackofficeLoginResponseSchema.parse((await x.login(email, pw)).json());
    if (login.next !== 'select_tenant') throw new Error('bukan pilih brand'); // >1 keanggotaan
    const loginTicket = login.tenants.find((m) => m.tenantId === I.tenant.A)?.loginTicket;
    const sel = await x.inject('POST', '/api/auth/select-tenant', { loginTicket });
    expect(sel.statusCode).toBe(200);
    const sA = BackofficeSessionSchema.parse(sel.json());
    expect(await sessionStatuses(x, I.tenant.A, I.user.Joko)).toEqual(['active']);

    const run = await reset(x, 'KOPC', email, { ack: true });
    const temp = tempOf(run);
    expect(run.stderr).toBe('');

    expect(await visibleResetAudits(x, t.tenantId)).toBe(1);
    expect(await visibleResetAudits(x, I.tenant.A)).toBe(0);
    expect(await visibleResetAudits(x, I.tenant.B)).toBe(0);
    expect(await sessionStatuses(x, I.tenant.A, I.user.Joko)).toEqual(['active']); // tidak disentuh
    expect((await x.refresh(sA.refreshToken)).statusCode).toBe(401);
    expect(await sessionStatuses(x, I.tenant.A, I.user.Joko)).toEqual(['revoked']);

    // Sandi sementara (dan hash-nya) tidak tersimpan di audit mana pun.
    const { rows } = await x.admin.query<{ t: string }>(
      `select coalesce(string_agg(a::text, ' '), '') as t from platform.audit_log a`,
    );
    expect(rows[0]?.t).not.toContain(temp);
    expect(rows[0]?.t).not.toContain('$argon2id$');
  });

  it('fungsi menolak konteks non-operator: tanpa tenant, atau konteks ber-user (token) → 42501', async () => {
    await expect(direct({})).rejects.toMatchObject({ code: '42501' });
    await expect(
      direct({ 'app.tenant_id': t.tenantId, 'app.user_id': t.userId }),
    ).rejects.toMatchObject({ code: '42501' });
    // Konteks operator tenant A tidak menjangkau akun yang hanya anggota KOPC.
    expect(await direct({ 'app.tenant_id': I.tenant.A })).toEqual({
      r: { ok: false, code: 'NOT_FOUND' },
    });
  });
});
