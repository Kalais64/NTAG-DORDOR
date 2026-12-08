// PLATFORM-004 AC5: katalog fungsi provision_tenant + batas hak sys_fn (melengkapi rls-catalog.int.test.ts).
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startHarness } from './support.js';
import type { Harness } from './support.js';

const FN = 'platform.provision_tenant(uuid,text,text,text,text,uuid,text)';
let h: Harness;
let admin: pg.Client;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

describe('provision-catalog (AC5)', () => {
  it('provision_tenant: SECURITY DEFINER milik sys_fn, search_path terkunci, EXECUTE hanya app', async () => {
    const { rows } = await admin.query(
      `select p.prosecdef as secdef, pg_get_userbyid(p.proowner) as owner, p.proconfig as config,
              (select array_agg(case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
                                order by a.grantee::regrole::text)::text[]
                 from aclexplode(p.proacl) a where a.privilege_type = 'EXECUTE') as exec
         from pg_proc p where p.oid = $1::regprocedure`,
      [FN],
    );
    expect(rows).toEqual([
      {
        secdef: true,
        owner: 'sys_fn',
        config: ['search_path=pg_catalog, platform'],
        exec: ['app', 'sys_fn'], // sys_fn = pemilik (hak bawaan owner), app = satu-satunya pemanggil
      },
    ]);
    for (const role of ['sys_relay', 'migrator']) {
      const { rows: r } = await admin.query(
        `select has_function_privilege($1, $2, 'EXECUTE') as ok`,
        [role, FN],
      );
      expect({ role, ok: (r[0] as { ok: boolean }).ok }).toEqual({ role, ok: false });
    }
  });

  it('sys_fn tanpa CREATE di schema mana pun dan tanpa hak di schema/tabel modul bisnis', async () => {
    const { rows: create } = await admin.query(
      `select nspname from pg_namespace where has_schema_privilege('sys_fn', oid, 'CREATE')`,
    );
    expect(create).toEqual([]);
    const { rows: grants } = await admin.query(
      `select n.nspname || '.' || c.relname || ':' || p.priv as g
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(priv)
        where n.nspname not in ('platform', 'pg_catalog', 'information_schema')
          and n.nspname !~ '^pg_' and c.relkind in ('r','p','v','m','f')
          and case when p.priv in ('SELECT','INSERT','UPDATE','REFERENCES')
                   then has_any_column_privilege('sys_fn', c.oid, p.priv)
                   else has_table_privilege('sys_fn', c.oid, p.priv) end`,
    );
    expect(grants).toEqual([]);
    const { rows: usage } = await admin.query(
      `select nspname from pg_namespace
        where nspname in ('iam','pos','shift','catalog','device') and has_schema_privilege('sys_fn', oid, 'USAGE')`,
    );
    expect(usage).toEqual([]);
  });

  it('hak sys_fn di platform persis kolom/aksi yang dipakai fungsi', async () => {
    const { rows } = await admin.query<{ g: string }>(
      `select c.relname || '.' || a.attname || ':' || p.priv as g
         from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'platform'
         join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
         cross join unnest(array['SELECT','INSERT','UPDATE']) p(priv)
        where has_column_privilege('sys_fn', c.oid, a.attnum, p.priv) order by 1`,
    );
    const g = rows.map((r) => r.g);
    expect(g.filter((x) => x.endsWith(':UPDATE'))).toEqual([]);
    expect(g.filter((x) => x.endsWith(':SELECT'))).toEqual([
      'account.email:SELECT',
      'account.id:SELECT',
      'account.status:SELECT',
      'audit_log.action:SELECT',
      'audit_log.occurred_at:SELECT',
      'platform_setting.key:SELECT',
      'platform_setting.value:SELECT',
      'tenant.code:SELECT', // CORE_IAM-004: resolver kode tenant
      'tenant.id:SELECT',
    ]);
    expect(g).not.toContain('account.password_hash:SELECT');
    expect(g.filter((x) => x.startsWith('outbox_event') || x.startsWith('idempotency'))).toEqual(
      [],
    );
  });
});
