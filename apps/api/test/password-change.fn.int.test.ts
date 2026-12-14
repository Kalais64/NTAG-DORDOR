// CORE_IAM-006 (lapisan DB): `account_change_password` mode wajib (tanpa konteks tenant) hanya untuk akun yang
// `must_change_password`; selain itu `STALE` tanpa perubahan + audit `rejected`. Role non-superuser `app`, Postgres asli.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { count } from './provisioning-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const ZERO = '00000000-0000-0000-0000-000000000000';
let h: Harness;
let admin: pg.Client;
let app: pg.Client;

async function makeAccount(email: string, must: boolean): Promise<string> {
  const id = uuidv7();
  await admin.query(
    `insert into platform.account (id, email, password_hash, must_change_password, status)
     values ($1, $2, $3, $4, 'active')`,
    [id, email, `$argon2id$fixture-${email}`, must],
  );
  return id;
}
const row = async (id: string) =>
  (
    await admin.query<{ hash: string; must: boolean; ver: number; at: Date | null }>(
      `select password_hash as hash, must_change_password as must, token_version as ver,
              password_changed_at as at from platform.account where id = $1`,
      [id],
    )
  ).rows[0];
const change = async (id: string, ver: number) =>
  (
    await app.query<{ r: unknown }>('select platform.account_change_password($1, $2, $3) as r', [
      id,
      ver,
      `$argon2id$baru-${id}`,
    ])
  ).rows[0]?.r;
const audits = async (id: string) =>
  (
    await admin.query<{ tenant_id: string; result: string }>(
      `select tenant_id, result from platform.audit_log
        where action = 'account.password_change' and entity_id = $1 order by id`,
      [id],
    )
  ).rows.map((a) => [a.tenant_id, a.result]);

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  app = await h.db.connect('app');
});
afterAll(async () => {
  await h.stop();
});

describe('password-change.fn (mode wajib)', () => {
  it('akun tanpa must_change_password → STALE walau (id, token_version) benar; tanpa perubahan, audit rejected', async () => {
    const id = await makeAccount('biasa@kota.id', false);
    const before = await row(id);
    expect(before?.ver).toBe(1);
    expect(await change(id, 1)).toEqual({ ok: false, code: 'STALE' });
    expect(await row(id)).toEqual(before);
    expect(await audits(id)).toEqual([[ZERO, 'rejected']]);
    expect(await count(admin, `platform.account_login_grant where account_id = $1`, [id])).toBe(0);
  });

  it('kontrol: akun must_change_password → ok sekali, versi naik, must false; ulang (kini tanpa must) → STALE', async () => {
    const id = await makeAccount('wajib@kota.id', true);
    expect(await change(id, 1)).toMatchObject({ ok: true, accountId: id, tokenVersion: 2 });
    const after = await row(id);
    expect(after).toMatchObject({ hash: `$argon2id$baru-${id}`, must: false, ver: 2 });
    expect(await change(id, 2)).toEqual({ ok: false, code: 'STALE' });
    expect(await row(id)).toEqual(after);
    expect(await audits(id)).toEqual([
      [ZERO, 'ok'],
      [ZERO, 'rejected'],
    ]);
  });
});

// QA-I006-02: hash hanya atas tiket ganti sandi yang belum dikonsumsi milik akun wajib-ganti dengan versi sama; hanya baca.
describe('account_forced_password_hash', () => {
  const grant = async (
    account: string,
    kind: string,
    opts: { consumed?: boolean; expired?: boolean } = {},
  ) => {
    const id = uuidv7();
    await admin.query(
      `insert into platform.account_login_grant (id, kind, account_id, expires_at, consumed_at)
       values ($1, $2, $3, now() + ($4 || ' minutes')::interval, $5)`,
      [id, kind, account, opts.expired ? '-1' : '5', opts.consumed ? new Date() : null],
    );
    return id;
  };
  const forced = async (jti: string, id: string, ver: number) =>
    (
      await app.query<{ r: unknown }>(
        'select platform.account_forced_password_hash($1, $2, $3) as r',
        [jti, id, ver],
      )
    ).rows[0]?.r;
  const lockCols = async (id: string) =>
    (
      await admin.query<{ failed: number; locked: Date | null }>(
        `select failed_login_count as failed, login_locked_until as locked
           from platform.account where id = $1`,
        [id],
      )
    ).rows[0];

  it('tiket sah → hash; consumed/kedaluwarsa/challenge/akun lain/versi usang/tanpa must/disabled → ok:false', async () => {
    const id = await makeAccount('fh-wajib@kota.id', true);
    const other = await makeAccount('fh-lain@kota.id', true);
    const before = await lockCols(id);
    const t = await grant(id, 'ticket');
    expect(await forced(t, id, 1)).toEqual({
      ok: true,
      passwordHash: '$argon2id$fixture-fh-wajib@kota.id',
    });
    const no = { ok: false };
    expect(await forced(await grant(id, 'ticket', { consumed: true }), id, 1)).toEqual(no);
    expect(await forced(await grant(id, 'ticket', { expired: true }), id, 1)).toEqual(no);
    expect(await forced(await grant(id, 'challenge'), id, 1)).toEqual(no);
    expect(await forced(t, other, 1)).toEqual(no);
    expect(await forced(t, id, 2)).toEqual(no);
    expect(await forced(uuidv7(), id, 1)).toEqual(no);
    expect(await lockCols(id)).toEqual(before);
    const biasa = await makeAccount('fh-biasa@kota.id', false);
    expect(await forced(await grant(biasa, 'ticket'), biasa, 1)).toEqual(no);
    await admin.query(`update platform.account set status = 'disabled' where id = $1`, [id]);
    expect(await forced(t, id, 1)).toEqual(no);
  });

  it('di dalam konteks tenant → 42501', async () => {
    await app.query('begin');
    await app.query(`select set_config('app.tenant_id', $1, true)`, [uuidv7()]);
    await expect(forced(uuidv7(), uuidv7(), 1)).rejects.toMatchObject({ code: '42501' });
    await app.query('rollback');
  });
});
