// CORE_IAM-008 AC1: reset kata sandi Owner oleh operator — sandi sementara wajib ganti, token_version +1, sesi backoffice
// dicabut, audit `ok` + catatan; reset membuka kunci login dan mematikan challenge/tiket lama; PIN tidak berubah.
// Postgres asli, role app + RLS, CLI lewat pool app.
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hashArgon2id } from '../src/platform/crypto/argon2id.js';
import { accountRow, code, startPwHarness } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';
import {
  OWNER,
  kopc,
  knownPassword,
  reset,
  resetAudits,
  sessionStatuses,
  tempOf,
} from './reset-password-support.js';

let x: PwHarness;
let t: { tenantId: string; userId: string };

/** Panggil fungsi login akun sebagai `app` tanpa konteks tenant (seperti platform/account). */
async function appCall(text: string, params: unknown[]): Promise<unknown> {
  const c = await x.h.db.connect('app');
  try {
    return (await c.query<{ r: unknown }>(text, params)).rows[0]?.r;
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  x = await startPwHarness();
  t = await kopc(x);
});
afterAll(async () => {
  await x.stop();
});

describe('cli.reset-password.happy (AC1)', () => {
  it('reset Owner bersesi: sandi sementara ≥20, wajib ganti, versi +1, sesi dicabut, audit ok; sandi lama 401', async () => {
    const pw = await knownPassword(x, OWNER);
    const s = await x.session(OWNER, pw);
    const before = await accountRow(x, OWNER);
    expect(await sessionStatuses(x, t.tenantId, t.userId)).toEqual(['active']);

    const run = await reset(x, 'kopc', 'Baru@Contoh.id', { note: 'permintaan Owner via WA 7/12' });
    const temp = tempOf(run);
    expect(run.result).toEqual({ ok: true, tempPassword: temp });
    expect(temp.length).toBeGreaterThanOrEqual(20);
    expect(run.stderr).toBe('');

    const after = await accountRow(x, OWNER);
    expect(after).toMatchObject({ id: before.id, must: true, ver: before.ver + 1, changed: true });
    expect(await sessionStatuses(x, t.tenantId, t.userId)).toEqual(['revoked']);
    expect((await x.refresh(s.refreshToken)).statusCode).toBe(401);
    expect(await resetAudits(x, t.tenantId)).toEqual([
      {
        result: 'ok',
        actor_label: 'platform-cli',
        entity_id: before.id,
        reason: 'permintaan Owner via WA 7/12',
        after: { userId: t.userId, tokenVersion: before.ver + 1, multiTenant: false },
      },
    ]);
    expect(code(await x.login(OWNER, pw))).toEqual([401, 'LOGIN_FAILED']);
    await x.ticket(OWNER, temp); // 403 PASSWORD_CHANGE_REQUIRED
  });

  it('akun terkunci + challenge & tiket belum terpakai → kunci dibuka, grant dikonsumsi, PIN tetap', async () => {
    const pin = await hashArgon2id(randomUUID());
    await x.admin.query('update iam."user" set pin_hash = $3 where tenant_id = $1 and id = $2', [
      t.tenantId,
      t.userId,
      pin,
    ]);
    await knownPassword(x, OWNER);
    const look = (await appCall('select platform.account_login_lookup($1) as r', [OWNER])) as {
      ok: boolean;
      challengeId: string;
    };
    expect(look.ok).toBe(true);
    const acc = await accountRow(x, OWNER);
    const ticket = randomUUID();
    await x.admin.query(
      `insert into platform.account_login_grant (id, kind, account_id, expires_at)
       values ($1, 'ticket', $2, now() + interval '5 minutes')`,
      [ticket, acc.id],
    );
    await x.admin.query(
      `update platform.account set failed_login_count = 3, login_locked_until = now() + interval '10 minutes'
        where id = $1`,
      [acc.id],
    );

    const temp = tempOf(await reset(x, 'KOPC', OWNER));

    const { rows } = await x.admin.query<{ n: number; locked: boolean }>(
      `select failed_login_count as n, login_locked_until is not null as locked from platform.account where id = $1`,
      [acc.id],
    );
    expect(rows).toEqual([{ n: 0, locked: false }]);
    const { rows: grants } = await x.admin.query<{ id: string; used: boolean }>(
      `select id, consumed_at is not null as used from platform.account_login_grant
        where id = any($1::uuid[]) order by id`,
      [[look.challengeId, ticket]],
    );
    expect(grants.map((g) => g.used)).toEqual([true, true]);
    expect(
      await appCall('select platform.account_login_record($1, true) as r', [look.challengeId]),
    ).toMatchObject({ ok: false });
    expect(
      await appCall('select platform.account_ticket_redeem($1, $2, $3, false) as r', [
        ticket,
        acc.id,
        acc.ver,
      ]),
    ).toEqual({ ok: false });
    await x.ticket(OWNER, temp); // 403 PASSWORD_CHANGE_REQUIRED, tanpa kunci
    const { rows: pins } = await x.admin.query<{ p: string }>(
      'select pin_hash as p from iam."user" where id = $1',
      [t.userId],
    );
    expect(pins).toEqual([{ p: pin }]);
  });
});
