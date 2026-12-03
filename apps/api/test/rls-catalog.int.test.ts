// AC1 PLATFORM-001: pagar katalog. Daftar tabel diambil dari pg_catalog, jadi schema/tabel baru otomatis ikut.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runMigrations } from '../src/platform/db/migrate.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

/** Schema yang dikecualikan eksplisit: sistem Postgres, tabel migrasi Drizzle, pg-boss. */
const EXCLUDED_SCHEMAS = ['pg_catalog', 'information_schema', 'pg_toast', 'drizzle', 'pgboss'];
const SCHEMA_FILTER = `n.nspname <> all($1::text[]) and n.nspname !~ '^pg_(temp|toast_temp)_'`;
const ALLOWLIST = ['platform.tenant', 'platform.platform_setting', 'platform.account'];
const RUNTIME_ROLES = ['app', 'sys_relay', 'sys_fn'];

let h: Harness;
let admin: pg.Client;

interface TableInfo {
  fqn: string;
  has_tenant: boolean;
  rls: boolean;
  force: boolean;
  policies: number;
  owner: string;
}

async function tables(): Promise<TableInfo[]> {
  const { rows } = await admin.query<TableInfo>(
    `select n.nspname || '.' || c.relname as fqn,
            exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id'
                      and not a.attisdropped) as has_tenant,
            c.relrowsecurity as rls, c.relforcerowsecurity as force,
            (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies,
            pg_get_userbyid(c.relowner) as owner
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and ${SCHEMA_FILTER}
      order by 1`,
    [EXCLUDED_SCHEMAS],
  );
  return rows;
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  await runMigrations(h.db.url('migrator')); // jalan kedua: harus idempoten (db:migrate diulang saat deploy)
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

describe('AC1 katalog RLS (rls-catalog)', () => {
  it('setiap tabel modul: tenant_id (kecuali allowlist), RLS ENABLE + FORCE, ≥1 policy, pemilik bukan role runtime', async () => {
    const all = await tables();
    expect(all.length).toBeGreaterThanOrEqual(11); // cegah lulus kosong
    for (const t of all) {
      expect({ t: t.fqn, tenant: t.has_tenant || ALLOWLIST.includes(t.fqn) }).toEqual({
        t: t.fqn,
        tenant: true,
      });
      expect({ t: t.fqn, rls: t.rls, force: t.force }).toEqual({
        t: t.fqn,
        rls: true,
        force: true,
      });
      expect({ t: t.fqn, hasPolicy: t.policies >= 1 }).toEqual({ t: t.fqn, hasPolicy: true });
      expect({ t: t.fqn, runtimeOwner: RUNTIME_ROLES.includes(t.owner) }).toEqual({
        t: t.fqn,
        runtimeOwner: false,
      });
    }
  });

  it('role runtime NOBYPASSRLS, bukan superuser; sys_fn NOLOGIN', async () => {
    const { rows } = await admin.query<{
      rolname: string;
      bypass: boolean;
      superuser: boolean;
      login: boolean;
    }>(
      `select rolname, rolbypassrls as bypass, rolsuper as superuser, rolcanlogin as login
         from pg_roles where rolname = any($1) order by 1`,
      [RUNTIME_ROLES],
    );
    expect(rows).toEqual([
      { rolname: 'app', bypass: false, superuser: false, login: true },
      { rolname: 'sys_fn', bypass: false, superuser: false, login: false },
      { rolname: 'sys_relay', bypass: false, superuser: false, login: true },
    ]);
  });

  it('pagar allowlist: tanpa INSERT/UPDATE/DELETE untuk app; platform.account tanpa SELECT (bila ada)', async () => {
    const present = (await tables()).map((t) => t.fqn).filter((f) => ALLOWLIST.includes(f));
    expect(present).toEqual(
      expect.arrayContaining(['platform.tenant', 'platform.platform_setting']),
    );
    for (const fqn of present) {
      const { rows } = await admin.query<{
        ins: boolean;
        upd: boolean;
        del: boolean;
        sel: boolean;
      }>(
        `select has_any_column_privilege('app', $1, 'INSERT') as ins,
                has_any_column_privilege('app', $1, 'UPDATE') as upd,
                has_table_privilege('app', $1, 'DELETE') or has_table_privilege('app', $1, 'TRUNCATE') as del,
                has_any_column_privilege('app', $1, 'SELECT') as sel`,
        [fqn],
      );
      const r = rows[0];
      // account: SELECT pun dilarang (akses lewat fungsi SECURITY DEFINER); tabel allowlist lain boleh dibaca.
      const selForbidden = fqn === 'platform.account' ? r?.sel : false;
      expect({ fqn, ins: r?.ins, upd: r?.upd, del: r?.del, selForbidden }).toEqual({
        fqn,
        ins: false,
        upd: false,
        del: false,
        selForbidden: false,
      });
    }
  });

  it('tidak ada policy untuk PUBLIC di schema modul', async () => {
    const { rows } = await admin.query<{ fqn: string }>(
      `select n.nspname || '.' || c.relname || ':' || p.polname as fqn
         from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
        where ${SCHEMA_FILTER} and 0 = any(p.polroles)`,
      [EXCLUDED_SCHEMAS],
    );
    expect(rows).toEqual([]);
  });

  it('sys_relay: policy & GRANT hanya pada platform.outbox_event (SELECT, UPDATE seq/published_at)', async () => {
    const { rows: policies } = await admin.query<{ fqn: string }>(
      `select distinct n.nspname || '.' || c.relname as fqn
         from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
        where ${SCHEMA_FILTER} and (select oid from pg_roles where rolname = 'sys_relay') = any(p.polroles)`,
      [EXCLUDED_SCHEMAS],
    );
    expect(policies).toEqual([{ fqn: 'platform.outbox_event' }]);

    const { rows: grants } = await admin.query<{ fqn: string; priv: string }>(
      `select n.nspname || '.' || c.relname as fqn, p.priv
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) as p(priv)
        where c.relkind in ('r','p','v','m','f') and ${SCHEMA_FILTER}
          and case when p.priv in ('SELECT','INSERT','UPDATE','REFERENCES')
                   then has_any_column_privilege('sys_relay', c.oid, p.priv)
                   else has_table_privilege('sys_relay', c.oid, p.priv) end
        order by 1, 2`,
      [EXCLUDED_SCHEMAS],
    );
    expect(grants).toEqual([
      { fqn: 'platform.outbox_event', priv: 'SELECT' },
      { fqn: 'platform.outbox_event', priv: 'UPDATE' },
    ]);

    const { rows: cols } = await admin.query<{ attname: string }>(
      `select attname from pg_attribute
        where attrelid = 'platform.outbox_event'::regclass and attnum > 0 and not attisdropped
          and has_column_privilege('sys_relay', attrelid, attnum, 'UPDATE') order by 1`,
    );
    expect(cols.map((c) => c.attname)).toEqual(['published_at', 'seq']);

    const { rows: schemas } = await admin.query<{ nspname: string }>(
      `select n.nspname from pg_namespace n
        where ${SCHEMA_FILTER} and n.nspname <> 'public' and has_schema_privilege('sys_relay', n.oid, 'USAGE')
        order by 1`,
      [EXCLUDED_SCHEMAS],
    );
    expect(schemas).toEqual([{ nspname: 'platform' }]);

    const { rows: seqs } = await admin.query<{ fqn: string }>(
      `select n.nspname || '.' || c.relname as fqn from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind = 'S' and ${SCHEMA_FILTER}
          and (has_sequence_privilege('sys_relay', c.oid, 'USAGE') or has_sequence_privilege('sys_relay', c.oid, 'UPDATE'))`,
      [EXCLUDED_SCHEMAS],
    );
    expect(seqs).toEqual([{ fqn: 'platform.outbox_event_seq' }]);
  });

  it('platform.outbox_event.seq: bigint, boleh kosong, unik', async () => {
    const { rows } = await admin.query<{ type: string; nullable: string; unique: boolean }>(
      `select data_type as type, is_nullable as nullable,
              exists (select 1 from pg_index i
                       where i.indrelid = 'platform.outbox_event'::regclass and i.indisunique
                         and i.indnkeyatts = 1 and i.indkey[0] = (select attnum from pg_attribute
                           where attrelid = 'platform.outbox_event'::regclass and attname = 'seq')) as unique
         from information_schema.columns
        where table_schema = 'platform' and table_name = 'outbox_event' and column_name = 'seq'`,
    );
    expect(rows).toEqual([{ type: 'bigint', nullable: 'YES', unique: true }]);
  });

  it('ADR-002: fungsi SECURITY DEFINER milik sys_fn, search_path terkunci, PUBLIC tanpa EXECUTE; sys_fn tanpa tabel', async () => {
    const { rows } = await admin.query<{
      fn: string;
      owner: string;
      locked: boolean;
      public_exec: boolean;
    }>(
      `select p.oid::regprocedure::text as fn, pg_get_userbyid(p.proowner) as owner,
              coalesce(exists (select 1 from unnest(p.proconfig) cfg
                                where cfg like 'search_path=%' and cfg not like '%pg_temp%' and cfg not like '%$user%'), false) as locked,
              p.proacl is null or exists (select 1 from aclexplode(p.proacl) a
                                           where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.prosecdef and ${SCHEMA_FILTER}`,
      [EXCLUDED_SCHEMAS],
    );
    for (const f of rows)
      expect(f).toEqual({ fn: f.fn, owner: 'sys_fn', locked: true, public_exec: false });

    const { rows: owned } = await admin.query<{ n: number }>(
      `select count(*)::int as n from pg_class where relowner = (select oid from pg_roles where rolname = 'sys_fn')
         and relkind in ('r','p','v','m','S','f')`,
    );
    expect(owned).toEqual([{ n: 0 }]);
  });
});
