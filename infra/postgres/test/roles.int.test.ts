// Bukti bahwa role aplikasi TIDAK bisa melewati RLS, di Postgres asli: cluster lokal (TEST_DATABASE_URL,
// database baru per file) atau Testcontainers (image docker-compose.yml). Keduanya memakai init/10-roles.sh.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startTestDatabase } from '../testing/test-database.js';
import type { TestDatabase } from '../testing/test-database.js';

const TENANT_A = '00000000-0000-7000-8000-00000000000a';
const TENANT_B = '00000000-0000-7000-8000-00000000000b';

let db: TestDatabase;

async function sqlState(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (err) {
    return (err as { code?: string }).code;
  }
}

beforeAll(async () => {
  db = await startTestDatabase();
});

afterAll(async () => {
  await db.stop();
});

describe('role database (init/10-roles.sh)', () => {
  it.each([
    ['migrator', true],
    ['app', true],
    ['sys_relay', true],
    ['sys_fn', false],
  ] as const)('%s bukan superuser, rolbypassrls=false, login=%s', async (role, canLogin) => {
    const admin = await db.connect('admin');
    const { rows } = await admin.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
      rolreplication: boolean;
      rolcanlogin: boolean;
    }>(
      `select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolcanlogin
         from pg_roles where rolname = $1`,
      [role],
    );
    expect(rows).toEqual([
      {
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
        rolcanlogin: canLogin,
      },
    ]);
  });

  it.each(['app', 'sys_relay', 'sys_fn'] as const)(
    '%s tidak memiliki objek apa pun dan bukan anggota role pemilik',
    async (role) => {
      const admin = await db.connect('admin');
      const { rows } = await admin.query<{
        owned: number;
        member_migrator: boolean;
        db_owner: string;
      }>(
        `select
           (select count(*)::int from pg_class c where c.relowner = (select oid from pg_roles where rolname = $1))
           + (select count(*)::int from pg_namespace n where n.nspowner = (select oid from pg_roles where rolname = $1))
             as owned,
           pg_has_role($1, 'migrator', 'MEMBER') as member_migrator,
           (select pg_get_userbyid(datdba) from pg_database where datname = current_database()) as db_owner`,
        [role],
      );
      expect(rows[0]).toEqual({ owned: 0, member_migrator: false, db_owner: 'migrator' });
    },
  );

  it('ADR-002: hanya migrator anggota sys_fn, tanpa INHERIT (bisa SET ROLE, tidak mewarisi hak)', async () => {
    const admin = await db.connect('admin');
    const { rows } = await admin.query<{
      member: string;
      admin_option: boolean;
      inherit_option: boolean;
      set_option: boolean;
    }>(
      `select pg_get_userbyid(member) as member, admin_option, inherit_option, set_option
         from pg_auth_members where roleid = (select oid from pg_roles where rolname = 'sys_fn')`,
    );
    expect(rows).toEqual([
      { member: 'migrator', admin_option: false, inherit_option: false, set_option: true },
    ]);
  });

  it('ADR-002: migrator bisa menyerahkan fungsi SECURITY DEFINER ke sys_fn', async () => {
    const migrator = await db.connect('migrator');
    // Urutan penting: REVOKE/GRANT selagi migrator masih owner. Setelah OWNER TO sys_fn, migrator
    // (INHERIT FALSE) tidak bisa GRANT lagi kecuali `SET ROLE sys_fn`. ACL ikut pindah ke owner baru.
    await migrator.query(`
      create schema fn_probe;
      grant usage, create on schema fn_probe to sys_fn;
      grant usage on schema fn_probe to app;
      create function fn_probe.whoami() returns text
        language sql security definer set search_path = pg_catalog
        as 'select current_user::text';
      revoke execute on function fn_probe.whoami() from public;
      grant execute on function fn_probe.whoami() to app;
      alter function fn_probe.whoami() owner to sys_fn;
    `);
    const { rows: acl } = await migrator.query<{ owner: string; app: boolean; relay: boolean }>(
      `select pg_get_userbyid(proowner) as owner,
              has_function_privilege('app', oid, 'EXECUTE') as app,
              has_function_privilege('sys_relay', oid, 'EXECUTE') as relay
         from pg_proc where oid = 'fn_probe.whoami()'::regprocedure`,
    );
    expect(acl).toEqual([{ owner: 'sys_fn', app: true, relay: false }]);

    const app = await db.connect('app');
    const { rows } = await app.query<{ who: string }>('select fn_probe.whoami() as who');
    expect(rows[0]?.who).toBe('sys_fn');
    // Tanpa INHERIT, migrator tidak memakai hak sys_fn secara otomatis.
    expect(
      await sqlState(migrator.query('grant execute on function fn_probe.whoami() to sys_relay')),
    ).toBe('42501');
  });

  it('app terhubung sebagai non-superuser dan tidak bisa membuat objek di public', async () => {
    const app = await db.connect('app');
    const { rows } = await app.query<{ su: string }>(
      `select current_setting('is_superuser') as su`,
    );
    expect(rows[0]?.su).toBe('off');
    expect(await sqlState(app.query('create table public.x (id int)'))).toBe('42501');
  });

  it('RLS + FORCE RLS berlaku untuk app: hanya baris tenant aktif yang terlihat', async () => {
    const migrator = await db.connect('migrator');
    await migrator.query(`
      create schema rls_probe;
      create table rls_probe.item (tenant_id uuid not null, name text not null);
      alter table rls_probe.item enable row level security;
      alter table rls_probe.item force row level security;
      create policy tenant_isolation on rls_probe.item
        using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
        with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
      grant usage on schema rls_probe to app;
      grant select, insert on rls_probe.item to app;
    `);

    const app = await db.connect('app');
    for (const [tenant, name] of [
      [TENANT_A, 'kopi susu A'],
      [TENANT_B, 'kopi susu B'],
    ] as const) {
      await app.query('begin');
      await app.query(`select set_config('app.tenant_id', $1, true)`, [tenant]);
      await app.query('insert into rls_probe.item (tenant_id, name) values ($1, $2)', [
        tenant,
        name,
      ]);
      await app.query('commit');
    }

    // Tanpa konteks tenant: tidak ada baris terlihat.
    const none = await app.query('select * from rls_probe.item');
    expect(none.rowCount).toBe(0);

    // Konteks tenant A: hanya baris A.
    await app.query('begin');
    await app.query(`select set_config('app.tenant_id', $1, true)`, [TENANT_A]);
    const onlyA = await app.query<{ tenant_id: string }>('select tenant_id from rls_probe.item');
    expect(onlyA.rows).toEqual([{ tenant_id: TENANT_A }]);

    // Menulis baris tenant lain ditolak (WITH CHECK).
    expect(
      await sqlState(
        app.query('insert into rls_probe.item (tenant_id, name) values ($1, $2)', [TENANT_B, 'x']),
      ),
    ).toBe('42501');
    await app.query('rollback');

    // Mematikan row_security tidak membuka data; Postgres menolak query.
    await app.query('set row_security = off');
    expect(await sqlState(app.query('select * from rls_probe.item'))).toBe('42501');
    await app.query('reset row_security');

    // Pemilik tabel (migrator) pun tunduk pada FORCE RLS.
    const ownerView = await migrator.query('select * from rls_probe.item');
    expect(ownerView.rowCount).toBe(0);
  });
});
