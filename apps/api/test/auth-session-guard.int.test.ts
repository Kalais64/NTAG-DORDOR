// PLATFORM-005 (temuan minor supervisor atas #27): kolom jejak iam.auth_session hanya berubah bersama transisi
// status miliknya (migrasi 0009). Trigger berlaku untuk semua role, jadi diuji lewat superuser; mutan = trigger 0008
// lama dipasang ulang di transaksi yang di-rollback → setiap pelanggaran harus lolos (test benar-benar membedakan).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { A, sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

type State = 'active' | 'rotated' | 'rotated+grace' | 'revoked' | 'rotated→revoked';

/** Baris baru `active`, lalu dibawa ke `state` lewat transisi sah. */
async function session(state: State): Promise<string> {
  const id = uuidv7();
  await admin.query(
    `insert into iam.auth_session (id, tenant_id, user_id, device_id, kind, family_id, refresh_token_hash,
                                   expires_at, family_expires_at)
     values ($1, $2, $3, $4, 'pos_pin', $5, $6, now() + interval '1 day', now() + interval '1 day')`,
    [id, A.tenant, A.user, uuidv7(), uuidv7(), (uuidv7() + uuidv7()).replaceAll('-', '')],
  );
  const set = (s: string) => admin.query(`update iam.auth_session set ${s} where id = $1`, [id]);
  if (state.startsWith('rotated')) await set(`status = 'rotated', rotated_at = now()`);
  if (state === 'rotated+grace') await set('grace_used = true');
  if (state === 'revoked' || state === 'rotated→revoked')
    await set(`status = 'revoked', revoked_at = now()`);
  return id;
}

const update = async (state: State, setClause: string) => {
  const id = await session(state);
  return sqlState(admin.query(`update iam.auth_session set ${setClause} where id = $1`, [id]));
};

const insert = (cols: string, vals: string) =>
  sqlState(
    admin.query(
      `insert into iam.auth_session (id, tenant_id, user_id, device_id, kind, family_id, refresh_token_hash,
                                     expires_at, family_expires_at, ${cols})
       values ($1, $2, $3, $4, 'pos_pin', $5, $6, now() + interval '1 day', now() + interval '1 day', ${vals})`,
      [uuidv7(), A.tenant, A.user, uuidv7(), uuidv7(), (uuidv7() + uuidv7()).replaceAll('-', '')],
    ),
  );

/** Pelanggaran yang lolos trigger 0008 (dan CHECK tabel) tetapi ditolak 0009. */
const VIOLATIONS: [string, () => Promise<string | undefined>][] = [
  [
    'rotated_at diisi pada baris active tanpa transisi',
    () => update('active', 'rotated_at = now()'),
  ],
  [
    'rotated_at diisi bersama active → revoked',
    () => update('active', `status = 'revoked', revoked_at = now(), rotated_at = now()`),
  ],
  [
    'revoked_at diisi pada baris rotated tanpa → revoked',
    () => update('rotated', 'revoked_at = now()'),
  ],
  [
    'revoked_at diisi pada baris active tanpa → revoked',
    () => update('active', 'revoked_at = now()'),
  ],
  ['grace_used pada baris revoked', () => update('rotated→revoked', 'grace_used = true')],
  [
    'grace_used bersama active → rotated',
    () => update('active', `status = 'rotated', rotated_at = now(), grace_used = true`),
  ],
  [
    'grace_used bersama rotated → revoked',
    () => update('rotated', `status = 'revoked', revoked_at = now(), grace_used = true`),
  ],
  ['INSERT baris revoked', () => insert('status, revoked_at', `'revoked', now()`)],
  [
    'INSERT baris rotated ber-grace',
    () => insert('status, rotated_at, grace_used', `'rotated', now(), true`),
  ],
  ['INSERT active ber-revoked_at', () => insert('revoked_at', 'now()')],
];

describe('auth-session.guard (trigger 0009)', () => {
  it.each(VIOLATIONS)('%s → 23514', async (_n, run) => {
    expect(await run()).toBe('23514');
  });

  it('pelanggaran lama tetap ditolak: grace_used kembali false, revoked → active, rotated_at diubah ulang', async () => {
    expect(await update('rotated+grace', 'grace_used = false')).toBe('23514');
    expect(await update('revoked', `status = 'active'`)).toBe('23514');
    expect(await update('rotated', `status = 'active'`)).toBe('23514');
    expect(await update('rotated', `rotated_at = now() + interval '1 s'`)).toBe('23514');
    expect(await update('revoked', `revoked_at = now() + interval '1 s'`)).toBe('23514');
  });

  it('transisi sah tetap jalan (jalur PLATFORM-005: rotasi, tenggang, logout/reuse)', async () => {
    expect(await update('active', `status = 'rotated', rotated_at = now()`)).toBeUndefined();
    expect(await update('rotated', 'grace_used = true')).toBeUndefined();
    expect(await update('rotated', `status = 'revoked', revoked_at = now()`)).toBeUndefined();
    expect(await update('rotated+grace', `status = 'revoked', revoked_at = now()`)).toBeUndefined();
    expect(await update('active', `status = 'revoked', revoked_at = now()`)).toBeUndefined();
    expect(await update('revoked', `updated_at = now()`)).toBeUndefined();
  });

  it('mutan: trigger 0008 lama tanpa guard INSERT → semua pelanggaran di atas lolos', async () => {
    const legacy = readFileSync(
      fileURLToPath(new URL('../drizzle/0008_auth_session_rls.sql', import.meta.url)),
      'utf8',
    );
    const fn = /CREATE FUNCTION iam\.auth_session_transition_guard\(\)[\s\S]*?END \$\$;/.exec(
      legacy,
    )?.[0];
    expect(fn).toBeDefined();
    await admin.query('begin');
    try {
      await admin.query(String(fn).replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION'));
      await admin.query('drop trigger auth_session_insert_guard on iam.auth_session');
      const states: [string, string | undefined][] = [];
      for (const [name, run] of VIOLATIONS) {
        await admin.query('savepoint v');
        states.push([name, await run()]);
        await admin.query('rollback to savepoint v');
      }
      expect(states).toEqual(VIOLATIONS.map(([name]) => [name, undefined]));
    } finally {
      await admin.query('rollback');
    }
  });
});
