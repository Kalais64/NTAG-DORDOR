// Role sys_boss (ADR-001 Amandemen 1) di Postgres asli: pemilik schema pgboss, login sendiri, NOBYPASSRLS,
// migrator bisa SET ROLE tanpa mewarisi haknya. Skrip init sama dengan lokal/CI (testing/test-database.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startTestDatabase } from '../testing/test-database.js';
import type { TestDatabase } from '../testing/test-database.js';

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

describe('role sys_boss (init/10-roles.sh)', () => {
  it('login, bukan superuser, NOBYPASSRLS, tanpa CREATEDB/CREATEROLE/REPLICATION, tidak memiliki objek', async () => {
    const admin = await db.connect('admin');
    const { rows } = await admin.query(
      `select rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication,
              pg_has_role('sys_boss', 'migrator', 'MEMBER') as member_migrator,
              (select count(*)::int from pg_class where relowner = r.oid)
                + (select count(*)::int from pg_namespace where nspowner = r.oid) as owned
         from pg_roles r where rolname = 'sys_boss'`,
    );
    expect(rows).toEqual([
      {
        rolcanlogin: true,
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        member_migrator: false,
        owned: 0,
      },
    ]);
  });

  it('hanya migrator anggota sys_boss: SET TRUE, INHERIT FALSE, tanpa ADMIN', async () => {
    const admin = await db.connect('admin');
    const { rows } = await admin.query(
      `select pg_get_userbyid(member) as member, admin_option, inherit_option, set_option
         from pg_auth_members where roleid = 'sys_boss'::regrole`,
    );
    expect(rows).toEqual([
      { member: 'migrator', admin_option: false, inherit_option: false, set_option: true },
    ]);
  });

  it('pola migrasi pg-boss: migrator membuat schema → OWNER TO sys_boss → SET ROLE untuk DDL', async () => {
    const migrator = await db.connect('migrator');
    await migrator.query('create schema boss_probe');
    await migrator.query('alter schema boss_probe owner to sys_boss');
    // Tanpa INHERIT, migrator tidak memakai hak pemilik schema secara otomatis.
    expect(await sqlState(migrator.query('create table boss_probe.t (id int)'))).toBe('42501');
    await migrator.query('set role sys_boss');
    await migrator.query('create table boss_probe.t (id int)');
    await migrator.query('reset role');

    const boss = await db.connect('sys_boss');
    const { rows } = await boss.query<{ u: string }>('select current_user::text as u');
    expect(rows[0]?.u).toBe('sys_boss');
    // Tanpa CREATE di database: pg-boss dipasang dengan createSchema: false di schema yang sudah ada.
    expect(await sqlState(boss.query('create schema if not exists boss_other'))).toBe('42501');
    expect(await sqlState(boss.query('create table public.x (id int)'))).toBe('42501');
  });
});
