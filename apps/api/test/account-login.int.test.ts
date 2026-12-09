// CORE_IAM-005 AC2–AC4 (lapisan DB): fungsi sys_fn account_* (ADR-002 Adendum 3 butir 2, 5–9). Role non-superuser `app`.
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AccountAuth } from '../src/platform/account/account-auth.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { NIL_UUID } from '../src/platform/tenancy/tenant-context.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { makeTenant } from './outlet-support.js';
import { asSysFn, count } from './provisioning-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;
let auth: AccountAuth;
let tA: string;
let tC: string;
let tClosed: string;

async function makeAccount(
  email: string,
  opts: { status?: string; must?: boolean; tenants?: string[] } = {},
): Promise<string> {
  const id = uuidv7();
  await admin.query(
    `insert into platform.account (id, email, password_hash, must_change_password, status)
     values ($1, $2, '$argon2id$fixture', $3, $4)`,
    [id, email, opts.must ?? false, opts.status ?? 'active'],
  );
  for (const t of opts.tenants ?? [])
    await admin.query(
      `insert into platform.user_tenant_membership (id, tenant_id, account_id, user_id, status)
       values ($1, $2, $3, $4, 'active')`,
      [uuidv7(), t, id, uuidv7()],
    );
  return id;
}
const acc = async (id: string) =>
  (
    await admin.query<{ n: number; until: Date | null; ver: number }>(
      `select failed_login_count as n, login_locked_until as until, token_version as ver
         from platform.account where id = $1`,
      [id],
    )
  ).rows[0];
const lockAudits = (id: string) =>
  count(admin, `platform.audit_log where action = 'auth.password_locked' and entity_id = $1`, [id]);
const setSetting = (key: string, v: number) =>
  admin.query(`update platform.platform_setting set value = $2::jsonb where key = $1`, [
    key,
    String(v),
  ]);
async function fail(email: string): Promise<void> {
  const l = await auth.lookup(email);
  if (l.ok) await auth.record(l.challengeId, false);
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  auth = new AccountAuth(drizzle({ client: h.appPool }));
  tA = await makeTenant(admin, 'KOTA', { status: 'active' });
  tC = await makeTenant(admin, 'CERAH', { status: 'suspended' });
  tClosed = await makeTenant(admin, 'TUTUP', { status: 'closed' });
});
afterAll(async () => {
  await h.stop();
});
beforeEach(async () => {
  await setSetting('auth.password_max_attempts', 10);
  await setSetting('auth.password_lock_minutes', 15);
});

describe('bo-login.grant (AC3): challenge sekali pakai, hitungan pesimis', () => {
  it('lookup: hanya akun active tidak terkunci mendapat hash + challenge; email tidak pernah di keluaran', async () => {
    const id = await makeAccount('rina@kota.id', { tenants: [tA] });
    await makeAccount('mati@kota.id', { status: 'disabled' });
    expect(await auth.lookup('tidakada@kota.id')).toEqual({ ok: false, reason: 'unknown' });
    expect(await auth.lookup('mati@kota.id')).toEqual({ ok: false, reason: 'disabled' });

    const l = await auth.lookup(' Rina@Kota.id ');
    expect(l.ok && l.passwordHash).toBe('$argon2id$fixture');
    expect(JSON.stringify(l)).not.toContain('rina@');
    // lookup tanpa record → tetap terhitung gagal (+1)
    expect((await acc(id))?.n).toBe(1);

    if (!l.ok) throw new Error('lookup');
    const r = await auth.record(l.challengeId, true);
    expect(r.ok && r.account.memberships.map((m) => m.tenantId)).toEqual([tA]);
    expect(r.ok && r.ticketJti).toBeUndefined(); // satu keanggotaan, tanpa ganti sandi → tanpa tiket
    expect(JSON.stringify(r)).not.toContain('rina@');
    expect((await acc(id))?.n).toBe(0);
    // challenge sudah dikonsumsi / tak dikenal / kedaluwarsa
    expect(await auth.record(l.challengeId, true)).toEqual({ ok: false, reason: 'bad_challenge' });
    expect(await auth.record(uuidv7(), true)).toEqual({ ok: false, reason: 'bad_challenge' });
    const l2 = await auth.lookup('rina@kota.id');
    if (!l2.ok) throw new Error('lookup');
    await admin.query(
      `update platform.account_login_grant set expires_at = now() - interval '1 second' where id = $1`,
      [l2.challengeId],
    );
    expect(await auth.record(l2.challengeId, true)).toEqual({ ok: false, reason: 'bad_challenge' });
  });

  it('dipanggil di dalam withTenant → 42501; app tanpa akses tabel account/account_login_grant/fungsi pembantu', async () => {
    for (const q of [
      sql`select platform.account_login_lookup('rina@kota.id')`,
      sql`select platform.account_auth_state(${uuidv7()}::uuid)`,
    ])
      expect(await sqlState(h.tenantDb.withTenant(forSeed(tA), (tx) => tx.execute(q)))).toBe(
        '42501',
      );
    const app = await h.db.connect('app');
    try {
      for (const q of [
        'select count(*) from platform.account',
        'select count(*) from platform.account_login_grant',
        `select platform.account_memberships_('${uuidv7()}')`,
        `select platform.account_login_lock_('${uuidv7()}', 1, 5)`,
        `select platform.account_login_setting_('x', 1, 1, 1)`,
      ])
        expect({ q, state: await sqlState(app.query(q)) }).toEqual({ q, state: '42501' });
    } finally {
      await app.end();
    }
  });
});

describe('bo-login.lockout (AC2)', () => {
  it('batas 5 (min rentang ERD), kunci 5 mnt: 5× salah → terkunci ±2 dtk, 1 audit UUID nol; saat terkunci tidak diperpanjang', async () => {
    await setSetting('auth.password_max_attempts', 5);
    await setSetting('auth.password_lock_minutes', 5);
    const id = await makeAccount('kunci@kota.id', { tenants: [tA] });
    for (let i = 0; i < 4; i++) await fail('kunci@kota.id');
    expect(await acc(id)).toMatchObject({ n: 4, until: null });
    await fail('kunci@kota.id');
    const locked = await acc(id);
    expect(locked?.n).toBe(0);
    expect(Math.abs((locked?.until?.getTime() ?? 0) - (Date.now() + 5 * 60_000))).toBeLessThan(
      2000,
    );
    expect(await lockAudits(id)).toBe(1);
    const { rows } = await admin.query(
      `select tenant_id, actor_label, result, entity_type from platform.audit_log
        where action = 'auth.password_locked' and entity_id = $1`,
      [id],
    );
    expect(rows).toEqual([
      { tenant_id: NIL_UUID, actor_label: null, result: 'ok', entity_type: 'account' },
    ]);

    // sandi benar saat terkunci: tidak ada hash/challenge, kunci tidak berubah
    expect(await auth.lookup('kunci@kota.id')).toEqual({ ok: false, reason: 'locked' });
    expect((await acc(id))?.until).toEqual(locked?.until);

    // Waktu tanpa jam palsu: kunci now+1 dtk → ditolak; now−1 dtk → hash keluar lagi.
    await admin.query(
      `update platform.account set login_locked_until = now() + interval '1 second' where id = $1`,
      [id],
    );
    expect((await auth.lookup('kunci@kota.id')).ok).toBe(false);
    await admin.query(
      `update platform.account set login_locked_until = now() - interval '1 second' where id = $1`,
      [id],
    );
    const l = await auth.lookup('kunci@kota.id');
    const r = l.ok ? await auth.record(l.challengeId, true) : l;
    expect(r.ok).toBe(true);
  });

  it('5 percobaan salah paralel dari hitungan 0 → kunci tepat sekali, 1 audit', async () => {
    await setSetting('auth.password_max_attempts', 5);
    const id = await makeAccount('paralel@kota.id', { tenants: [tA] });
    await Promise.all(Array.from({ length: 5 }, () => fail('paralel@kota.id')));
    expect((await acc(id))?.until).not.toBeNull();
    expect(await lockAudits(id)).toBe(1);
  });

  it('lookup berulang tanpa record (crash) melewati batas → dikunci oleh lookup, tanpa hash', async () => {
    await setSetting('auth.password_max_attempts', 5);
    const id = await makeAccount('crash@kota.id');
    for (let i = 0; i < 5; i++) expect((await auth.lookup('crash@kota.id')).ok).toBe(true);
    expect(await auth.lookup('crash@kota.id')).toEqual({ ok: false, reason: 'locked' });
    expect((await acc(id))?.until).not.toBeNull();
    expect(await lockAudits(id)).toBe(1);
  });

  it('sentinel: app + GUC UUID nol (3 ejaan) 0 baris & INSERT ditolak; migrator membaca; sys_fn tidak bisa action lain', async () => {
    const app = await h.db.connect('app');
    try {
      for (const spelling of [NIL_UUID, NIL_UUID.toUpperCase(), `{${NIL_UUID}}`]) {
        await app.query('begin');
        await app.query(`select set_config('app.tenant_id', $1, true)`, [spelling]);
        const seen = await app.query(`select count(*)::int as n from platform.audit_log`);
        expect({ spelling, rows: seen.rows }).toEqual({ spelling, rows: [{ n: 0 }] });
        const state = await sqlState(
          app.query(
            `insert into platform.audit_log (id, tenant_id, action, entity_type, entity_id)
             values (gen_random_uuid(), $1, 'auth.password_locked', 'account', 'x')`,
            [NIL_UUID],
          ),
        );
        expect({ spelling, state }).toEqual({ spelling, state: '42501' });
        await app.query('rollback');
      }
    } finally {
      await app.end();
    }
    const migrator = await h.db.connect('migrator');
    try {
      const { rows } = await migrator.query<{ n: number }>(
        `select count(*)::int as n from platform.audit_log where action = 'auth.password_locked'`,
      );
      expect(rows[0]?.n).toBeGreaterThan(0);
    } finally {
      await migrator.end();
    }
    const insert = (action: string, label: string) =>
      asSysFn(
        admin,
        `insert into platform.audit_log (id, tenant_id, actor_label, action, entity_type, entity_id)
         values (gen_random_uuid(), '${NIL_UUID}', ${label}, '${action}', 'account', 'x')`,
      );
    expect((await insert('auth.password_locked', 'null')).state).toBeUndefined();
    expect((await insert('auth.backoffice_login', 'null')).state).toBe('42501');
    expect((await insert('auth.password_locked', `'platform-cli'`)).state).toBe('42501');
  });
});

describe('bo-login.select-tenant (AC3): tiket sekali pakai', () => {
  async function loginTicket(email: string) {
    const l = await auth.lookup(email);
    if (!l.ok) throw new Error('lookup');
    const r = await auth.record(l.challengeId, true);
    if (!r.ok || r.ticketJti === undefined) throw new Error('record');
    return { account: r.account, jti: r.ticketJti, mustChange: r.mustChangePassword };
  }

  it('A + C (+ tenant closed tidak muncul) → tiket; redeem sekali, aid lain/tokenVersion lain/kedaluwarsa ditolak', async () => {
    const id = await makeAccount('dua@kota.id', { tenants: [tA, tC, tClosed] });
    const t = await loginTicket('dua@kota.id');
    expect(t.account.memberships.map((m) => m.tenantId).sort()).toEqual([tA, tC].sort());
    expect(t.account.memberships.find((m) => m.tenantId === tC)?.tenantStatus).toBe('suspended');

    expect(await auth.redeemTicket(t.jti, uuidv7(), 1)).toBeUndefined(); // aid lain: tidak dikonsumsi
    const ok = await auth.redeemTicket(t.jti, id, 1);
    expect(ok?.email).toBe('dua@kota.id');
    expect(ok?.nextJti).toBeUndefined();
    expect(await auth.redeemTicket(t.jti, id, 1)).toBeUndefined(); // dipakai ulang

    const t2 = await loginTicket('dua@kota.id');
    await admin.query(`update platform.account set token_version = 2 where id = $1`, [id]);
    expect(await auth.redeemTicket(t2.jti, id, 1)).toBeUndefined();
    expect(await auth.redeemTicket(t2.jti, id, 2)).toBeUndefined(); // sudah terkonsumsi walau ditolak

    const t3 = await loginTicket('dua@kota.id');
    await admin.query(
      `update platform.account_login_grant set expires_at = now() - interval '1 second' where id = $1`,
      [t3.jti],
    );
    expect(await auth.redeemTicket(t3.jti, id, 2)).toBeUndefined();
  });

  it('keanggotaan dicabut sebelum redeem → tidak ada di daftar; next=true mewarisi expires_at tiket asal', async () => {
    const id = await makeAccount('cabut@kota.id', { tenants: [tA, tC] });
    const t = await loginTicket('cabut@kota.id');
    await admin.query(
      `update platform.user_tenant_membership set status = 'revoked' where account_id = $1 and tenant_id = $2`,
      [id, tC],
    );
    const r = await auth.redeemTicket(t.jti, id, 1, true);
    expect(r?.account.memberships.map((m) => m.tenantId)).toEqual([tA]);
    const { rows } = await admin.query<{ kind: string; same: boolean }>(
      `select n.kind, n.expires_at = o.expires_at as same from platform.account_login_grant n, platform.account_login_grant o
        where n.id = $1 and o.id = $2`,
      [r?.nextJti, t.jti],
    );
    expect(rows).toEqual([{ kind: 'ticket', same: true }]);
  });

  it('must_change_password → tiket walau satu keanggotaan; auth_state hanya status/versi/email', async () => {
    const id = await makeAccount('baru@kota.id', { must: true, tenants: [tA] });
    const t = await loginTicket('baru@kota.id');
    expect(t.mustChange).toBe(true);
    expect(await auth.authState(id)).toEqual({
      status: 'active',
      tokenVersion: 1,
      email: 'baru@kota.id',
    });
    expect(await auth.authState(uuidv7())).toBeUndefined();
  });
});
