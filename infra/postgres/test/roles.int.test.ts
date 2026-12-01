// Bukti bahwa role aplikasi TIDAK bisa melewati RLS (Postgres asli via Testcontainers,
// memakai image yang sama dengan docker-compose.yml dan skrip init yang sama).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const composeFile = fileURLToPath(new URL('../../../docker-compose.yml', import.meta.url));
const initScript = fileURLToPath(new URL('../init/10-roles.sh', import.meta.url));

const imageMatch = /^\s*image:\s*(postgres:\S+)\s*$/m.exec(readFileSync(composeFile, 'utf8'));
if (!imageMatch?.[1]) throw new Error('image postgres tidak ditemukan di docker-compose.yml');
const IMAGE = imageMatch[1];

const DB = 'seduhin';
const PW = {
  postgres: 'test-superuser-pw',
  migrator: 'test-migrator-pw',
  app: 'test-app-pw',
  sys_relay: 'test-relay-pw',
} as const;
type Role = keyof typeof PW;

const TENANT_A = '00000000-0000-7000-8000-00000000000a';
const TENANT_B = '00000000-0000-7000-8000-00000000000b';

let container: StartedPostgreSqlContainer;
const clients: pg.Client[] = [];

async function connect(role: Role): Promise<pg.Client> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const client = new pg.Client({
      host: container.getHost(),
      port: container.getPort(),
      database: DB,
      user: role,
      password: PW[role],
    });
    try {
      await client.connect();
      clients.push(client);
      return client;
    } catch (err) {
      await client.end().catch(() => undefined);
      if (Date.now() > deadline) throw err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

async function sqlState(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (err) {
    return (err as { code?: string }).code;
  }
}

beforeAll(async () => {
  container = await new PostgreSqlContainer(IMAGE)
    .withDatabase(DB)
    .withUsername('postgres')
    .withPassword(PW.postgres)
    .withEnvironment({
      DB_MIGRATOR_PASSWORD: PW.migrator,
      DB_APP_PASSWORD: PW.app,
      DB_SYS_RELAY_PASSWORD: PW.sys_relay,
    })
    .withCopyFilesToContainer([
      { source: initScript, target: '/docker-entrypoint-initdb.d/10-roles.sh', mode: 0o755 },
    ])
    .start();
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.end().catch(() => undefined)));
  await container.stop();
});

describe('role database (docker-compose + init/10-roles.sh)', () => {
  it.each(['migrator', 'app', 'sys_relay'] as const)(
    '%s bukan superuser dan rolbypassrls=false',
    async (role) => {
      const su = await connect('postgres');
      const { rows } = await su.query<{
        rolsuper: boolean;
        rolbypassrls: boolean;
        rolcreaterole: boolean;
        rolcreatedb: boolean;
        rolreplication: boolean;
      }>(
        `select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication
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
        },
      ]);
    },
  );

  it.each(['app', 'sys_relay'] as const)(
    '%s tidak memiliki objek apa pun dan bukan anggota role pemilik',
    async (role) => {
      const su = await connect('postgres');
      const { rows } = await su.query<{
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

  it('app terhubung sebagai non-superuser dan tidak bisa membuat objek di public', async () => {
    const app = await connect('app');
    const { rows } = await app.query<{ su: string }>(
      `select current_setting('is_superuser') as su`,
    );
    expect(rows[0]?.su).toBe('off');
    expect(await sqlState(app.query('create table public.x (id int)'))).toBe('42501');
  });

  it('RLS + FORCE RLS berlaku untuk app: hanya baris tenant aktif yang terlihat', async () => {
    const migrator = await connect('migrator');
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

    const app = await connect('app');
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
