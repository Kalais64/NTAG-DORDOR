// AC1 PLATFORM-001: pagar katalog. Daftar tabel diambil dari pg_catalog, jadi schema/tabel baru otomatis ikut.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runMigrations } from '../src/platform/db/migrate.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

/** Schema yang dikecualikan eksplisit: sistem Postgres, tabel migrasi Drizzle, pg-boss. */
const EXCLUDED_SCHEMAS = ['pg_catalog', 'information_schema', 'pg_toast', 'drizzle', 'pgboss'];
const SCHEMA_FILTER = `n.nspname <> all($1::text[]) and n.nspname !~ '^pg_(temp|toast_temp)_'`;
const ALLOWLIST = [
  'platform.tenant',
  'platform.platform_setting',
  'platform.account',
  // CORE_IAM-005 (ADR-002 Adendum 3 butir 5d): bukti login sekali pakai, hanya fungsi sys_fn.
  'platform.account_login_grant',
];
/** Tabel allowlist yang bahkan tidak boleh dibaca `app` (akses hanya lewat fungsi SECURITY DEFINER). */
const NO_APP_READ = ['platform.account', 'platform.account_login_grant'];
/** Fungsi milik `sys_fn` yang boleh dieksekusi `app` (sorted). Menambah = review supervisor (ADR-002). */
const SYS_FN_APP_EXECUTABLE = [
  'platform.account_auth_state(uuid)', // CORE_IAM-005 (0025)
  'platform.account_change_password(uuid,integer,text)', // CORE_IAM-006 (0031)
  'platform.account_forced_password_hash(uuid,uuid,integer)', // CORE_IAM-006 QA-I006-02 (0034)
  'platform.account_login_lookup(text)', // CORE_IAM-005 (0025)
  'platform.account_login_record(uuid,boolean)', // CORE_IAM-005 (0025)
  'platform.account_password_min_length()', // CORE_IAM-006 (0031)
  'platform.account_reset_password(text,text,text,boolean)', // CORE_IAM-008 (0032)
  'platform.account_ticket_redeem(uuid,uuid,integer,boolean)', // CORE_IAM-005 (0025)
  'platform.provision_tenant(uuid,text,text,text,text,uuid,text)', // PLATFORM-004 (0005)
  'platform.purge_auth_sessions(integer,uuid)', // PLATFORM-012 (0035)
  'platform.purge_login_grants(integer)', // PLATFORM-012 (0035)
  'platform.resolve_tenant_code(text)', // CORE_IAM-004 (0013)
];
const RUNTIME_ROLES = ['app', 'sys_relay', 'sys_fn', 'sys_boss'];
/** Tabel append-only (ERD §1): role runtime tanpa UPDATE/DELETE/TRUNCATE. Ledger modul lain ditambahkan di sini. */
const APPEND_ONLY = ['platform.audit_log', 'platform.processed_event', 'catalog.price_snapshot'];
/** View/matview tanpa security_invoker yang sudah di-review (QA-E3-05). Menambah = review supervisor. */
const VIEW_ALLOWLIST: string[] = [];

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

  it('QA-E3-05: setiap view security_invoker=true; matview hanya lewat allowlist ber-review', async () => {
    // View dieksekusi dengan hak pemiliknya (migrator, policy USING(true) di tabel allowlist) kecuali
    // security_invoker → RLS tabel dasar terlewati. Matview tidak bisa security_invoker: wajib di-review.
    const badViews = async (c: pg.Client) =>
      (
        await c.query<{ fqn: string }>(
          `select n.nspname || '.' || c.relname || ' (' || c.relkind::text || ')' as fqn
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('v', 'm') and ${SCHEMA_FILTER}
              and not (n.nspname || '.' || c.relname = any($2::text[]))
              and (c.relkind = 'm' or not coalesce('security_invoker=true' = any(c.reloptions)
                                                   or 'security_invoker=on' = any(c.reloptions), false))
            order by 1`,
          [EXCLUDED_SCHEMAS, VIEW_ALLOWLIST],
        )
      ).rows.map((r) => r.fqn);
    expect(await badViews(admin)).toEqual([]);

    // Cegah lulus kosong (belum ada view): query di atas harus menangkap mutan drill E3 #8.
    await admin.query('begin');
    try {
      await admin.query(
        `create view platform.e3_probe as select id from platform.tenant;
         create view platform.e3_probe_ok with (security_invoker = true) as select id from platform.tenant;
         create materialized view platform.e3_probe_mv as select id from platform.tenant`,
      );
      expect(await badViews(admin)).toEqual(['platform.e3_probe (v)', 'platform.e3_probe_mv (m)']);
    } finally {
      await admin.query('rollback');
    }
  });

  it('role runtime NOBYPASSRLS, bukan superuser; sys_fn NOLOGIN; sys_boss login sendiri', async () => {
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
      { rolname: 'sys_boss', bypass: false, superuser: false, login: true },
      { rolname: 'sys_fn', bypass: false, superuser: false, login: false },
      { rolname: 'sys_relay', bypass: false, superuser: false, login: true },
    ]);
  });

  it('pagar allowlist: tanpa INSERT/UPDATE/DELETE untuk app; platform.account tanpa SELECT (bila ada)', async () => {
    const present = (await tables()).map((t) => t.fqn).filter((f) => ALLOWLIST.includes(f));
    expect(present).toEqual(
      expect.arrayContaining([
        'platform.tenant',
        'platform.platform_setting',
        'platform.account',
        'platform.account_login_grant',
      ]),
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
      // account/account_login_grant: SELECT pun dilarang (akses lewat fungsi SECURITY DEFINER); allowlist lain boleh dibaca.
      const selForbidden = NO_APP_READ.includes(fqn) ? r?.sel : false;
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

    // Daftar EKSAK fungsi milik sys_fn yang bisa dieksekusi `app` (pintu SECURITY DEFINER ber-review). Pembantu
    // internal (`*_`) tidak boleh muncul; fungsi baru wajib ditambahkan di SYS_FN_APP_EXECUTABLE secara sadar.
    const { rows: appExec } = await admin.query<{ fn: string }>(
      `select p.oid::regprocedure::text as fn
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proowner = (select oid from pg_roles where rolname = 'sys_fn') and ${SCHEMA_FILTER}
          and has_function_privilege('app', p.oid, 'EXECUTE')`,
      [EXCLUDED_SCHEMAS],
    );
    expect(appExec.map((r) => r.fn).sort()).toEqual(SYS_FN_APP_EXECUTABLE);

    const { rows: owned } = await admin.query<{ n: number }>(
      `select count(*)::int as n from pg_class where relowner = (select oid from pg_roles where rolname = 'sys_fn')
         and relkind in ('r','p','v','m','S','f')`,
    );
    expect(owned).toEqual([{ n: 0 }]);
  });
});

describe('katalog policy & hak sys_fn (CORE_IAM-004 AC3, ADR-002 Adendum 2)', () => {
  it('policy TO sys_fn persis daftar ber-review (provisioning + resolver kode tenant)', async () => {
    const { rows } = await admin.query<{ p: string }>(
      `select pp.schemaname || '.' || pp.tablename || ':' || pp.policyname || ':' || pp.cmd as p
         from pg_policies pp where 'sys_fn' = any(pp.roles) order by 1`,
    );
    expect(rows.map((r) => r.p)).toEqual([
      'iam.auth_session:auth_session_purge_delete:DELETE', // PLATFORM-012
      'iam.auth_session:auth_session_purge_read:SELECT', // PLATFORM-012
      'platform.account:account_login_update:UPDATE',
      'platform.account:account_provision_insert:INSERT',
      'platform.account:account_provision_read:SELECT',
      'platform.account_login_grant:login_grant_consume:UPDATE',
      'platform.account_login_grant:login_grant_insert:INSERT',
      'platform.account_login_grant:login_grant_purge_delete:DELETE', // PLATFORM-012
      'platform.account_login_grant:login_grant_read:SELECT',
      'platform.audit_log:auth_session_purge_audit_insert:INSERT', // PLATFORM-012
      'platform.audit_log:password_change_audit_insert:INSERT',
      'platform.audit_log:provision_audit_insert:INSERT',
      'platform.audit_log:provision_audit_read:SELECT',
      'platform.audit_log:reset_audit_insert:INSERT', // CORE_IAM-008
      'platform.audit_log:reset_audit_read:SELECT', // CORE_IAM-008
      'platform.audit_log:resolve_audit_insert:INSERT',
      'platform.audit_log:resolve_audit_read:SELECT',
      'platform.audit_log:sentinel_audit_insert:INSERT',
      'platform.platform_setting:login_setting_read:SELECT',
      'platform.platform_setting:provisioning_setting_read:SELECT',
      'platform.platform_setting:reset_setting_read:SELECT', // CORE_IAM-008
      'platform.platform_setting:resolve_setting_read:SELECT',
      'platform.subscription:subscription_provision:INSERT',
      'platform.tenant:tenant_provision:INSERT',
      'platform.tenant:tenant_resolve_read:SELECT',
      'platform.user_tenant_membership:membership_login_read:SELECT',
      'platform.user_tenant_membership:membership_provision:INSERT',
    ]);
  });

  it('predikat policy resolver sempit: baca hanya tenant.resolve, setelan hanya kuncinya, UUID nol hanya sentinel', async () => {
    const { rows } = await admin.query<{ name: string; qual: string | null; chk: string | null }>(
      `select policyname as name, qual, with_check as chk from pg_policies
        where policyname in ('resolve_audit_read', 'resolve_setting_read', 'sentinel_audit_insert',
                             'password_change_audit_insert', 'login_setting_read', 'reset_audit_insert',
                             'reset_audit_read', 'reset_setting_read')
        order by 1`,
    );
    expect(rows).toEqual([
      {
        name: 'login_setting_read',
        qual:
          "(key = ANY (ARRAY['auth.password_max_attempts'::text, 'auth.password_lock_minutes'::text, " +
          "'auth.password_min_length'::text]))",
        chk: null,
      },
      // CORE_IAM-006: audit mode sukarela hanya di tenant konteks, hanya action ganti sandi, tanpa label.
      {
        name: 'password_change_audit_insert',
        qual: null,
        chk:
          "((tenant_id = platform.current_tenant_id()) AND (action = 'account.password_change'::text) " +
          "AND (actor_label IS NULL) AND (entity_type = 'account'::text))",
      },
      // CORE_IAM-008: audit reset hanya tenant konteks + label CLI; baca rate-limit tanpa penolakan RATE_LIMITED.
      {
        name: 'reset_audit_insert',
        qual: null,
        chk:
          "((tenant_id = platform.current_tenant_id()) AND (action = 'account.password_reset'::text) " +
          "AND (actor_label = 'platform-cli'::text) AND (entity_type = 'account'::text))",
      },
      {
        name: 'reset_audit_read',
        qual:
          "((tenant_id = platform.current_tenant_id()) AND (action = 'account.password_reset'::text) " +
          "AND ((after ->> 'rejectCode'::text) IS DISTINCT FROM 'RATE_LIMITED'::text))",
        chk: null,
      },
      {
        name: 'reset_setting_read',
        qual: "(key = 'cli.password_reset_max_per_hour'::text)",
        chk: null,
      },
      { name: 'resolve_audit_read', qual: "(action = 'tenant.resolve'::text)", chk: null },
      { name: 'resolve_setting_read', qual: "(key = 'cli.resolve_max_per_hour'::text)", chk: null },
      {
        name: 'sentinel_audit_insert',
        qual: null,
        chk:
          "((tenant_id = '00000000-0000-0000-0000-000000000000'::uuid) AND (((action = 'tenant.resolve'::text) " +
          "AND (actor_label = 'platform-cli'::text)) OR ((action = ANY (ARRAY['auth.password_locked'::text, " +
          "'account.password_change'::text])) " +
          "AND (actor_label IS NULL) AND (entity_type = 'account'::text))))",
      },
    ]);
  });

  it.each([
    'platform.resolve_tenant_code(text)',
    // CORE_IAM-005 (Adendum 3 butir 9)
    'platform.account_login_lookup(text)',
    'platform.account_login_record(uuid,boolean)',
    'platform.account_ticket_redeem(uuid,uuid,integer,boolean)',
    'platform.account_auth_state(uuid)',
    // CORE_IAM-006
    'platform.account_change_password(uuid,integer,text)',
    'platform.account_password_min_length()',
    'platform.account_forced_password_hash(uuid,uuid,integer)',
    // CORE_IAM-008
    'platform.account_reset_password(text,text,text,boolean)',
  ])('%s: SECURITY DEFINER milik sys_fn, search_path terkunci, EXECUTE hanya app', async (fn) => {
    const { rows } = await admin.query(
      `select p.prosecdef as secdef, pg_get_userbyid(p.proowner) as owner, p.proconfig as config
         from pg_proc p where p.oid = $1::regprocedure`,
      [fn],
    );
    expect(rows).toEqual([
      { secdef: true, owner: 'sys_fn', config: ['search_path=pg_catalog, platform'] },
    ]);
    const { rows: exec } = await admin.query<{ r: string; ok: boolean }>(
      `select r, has_function_privilege(r, $1, 'EXECUTE') as ok
         from unnest(array['app', 'sys_relay', 'migrator']) r order by 1`,
      [fn],
    );
    expect(exec).toEqual([
      { r: 'app', ok: true },
      { r: 'migrator', ok: false },
      { r: 'sys_relay', ok: false },
    ]);
  });

  it.each([
    // PLATFORM-012 (0035): search_path kosong ('') + EXECUTE hanya app.
    'platform.purge_auth_sessions(integer,uuid)',
    'platform.purge_login_grants(integer)',
  ])(
    '%s: SECURITY DEFINER milik sys_fn, search_path kosong terkunci, EXECUTE hanya app',
    async (fn) => {
      const { rows } = await admin.query(
        `select p.prosecdef as secdef, pg_get_userbyid(p.proowner) as owner, p.proconfig as config
           from pg_proc p where p.oid = $1::regprocedure`,
        [fn],
      );
      expect(rows).toEqual([{ secdef: true, owner: 'sys_fn', config: ['search_path=""'] }]);
      const { rows: exec } = await admin.query<{ r: string; ok: boolean }>(
        `select r, has_function_privilege(r, $1, 'EXECUTE') as ok
           from unnest(array['app', 'migrator', 'sys_boss', 'sys_relay']) r order by 1`,
        [fn],
      );
      expect(exec).toEqual([
        { r: 'app', ok: true },
        { r: 'migrator', ok: false },
        { r: 'sys_boss', ok: false },
        { r: 'sys_relay', ok: false },
      ]);
    },
  );
});

describe('pagar hak & policy tambahan (review supervisor PLATFORM-001)', () => {
  it('M4: hak sys_relay di schema pgboss persis USAGE, SELECT version/queue, INSERT + SELECT(id) job/job_common', async () => {
    const { rows: tablePrivs } = await admin.query<{ rel: string; priv: string }>(
      `select c.relname as rel, p.priv
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) as p(priv)
        where n.nspname = 'pgboss' and c.relkind in ('r','p','v','m','f')
          and has_table_privilege('sys_relay', c.oid, p.priv)
        order by 1, 2`,
    );
    expect(tablePrivs).toEqual([
      { rel: 'job', priv: 'INSERT' },
      { rel: 'job_common', priv: 'INSERT' },
      { rel: 'queue', priv: 'SELECT' },
      { rel: 'version', priv: 'SELECT' },
    ]);

    const { rows: colPrivs } = await admin.query<{ col: string; priv: string }>(
      `select c.relname || '.' || a.attname as col, p.priv
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
         cross join unnest(array['SELECT','INSERT','UPDATE','REFERENCES']) as p(priv)
        where n.nspname = 'pgboss' and c.relkind in ('r','p','v','m','f')
          and has_column_privilege('sys_relay', c.oid, a.attnum, p.priv)
          and not has_table_privilege('sys_relay', c.oid, p.priv)
        order by 1, 2`,
    );
    expect(colPrivs).toEqual([
      { col: 'job.id', priv: 'SELECT' },
      { col: 'job_common.id', priv: 'SELECT' },
    ]);

    const { rows: other } = await admin.query<{ what: string }>(
      `select 'sequence ' || c.relname as what
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'pgboss' and c.relkind = 'S'
          and (has_sequence_privilege('sys_relay', c.oid, 'USAGE') or has_sequence_privilege('sys_relay', c.oid, 'SELECT')
               or has_sequence_privilege('sys_relay', c.oid, 'UPDATE'))
       union all
       select 'function ' || p.oid::regprocedure::text
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'pgboss'
          and exists (select 1 from aclexplode(p.proacl) x
                       where x.grantee = (select oid from pg_roles where rolname = 'sys_relay'))
       union all
       select 'schema CREATE' where has_schema_privilege('sys_relay', 'pgboss', 'CREATE')
       union all
       select 'schema tanpa USAGE' where not has_schema_privilege('sys_relay', 'pgboss', 'USAGE')`,
    );
    expect(other).toEqual([]);
  });

  it('PLATFORM-007 AC4: semua objek pgboss milik sys_boss, tanpa SECURITY DEFINER', async () => {
    const { rows } = await admin.query<{ what: string; owner: string }>(
      `select 'schema' as what, pg_get_userbyid(nspowner) as owner from pg_namespace where nspname = 'pgboss'
       union all
       select c.relkind::text || ' ' || c.relname, pg_get_userbyid(c.relowner) from pg_class c
        where c.relnamespace = 'pgboss'::regnamespace
       union all
       select 'fn ' || p.oid::regprocedure::text, pg_get_userbyid(p.proowner) from pg_proc p
        where p.pronamespace = 'pgboss'::regnamespace
       union all
       select 'type ' || t.typname, pg_get_userbyid(t.typowner) from pg_type t
        where t.typnamespace = 'pgboss'::regnamespace`,
    );
    expect(rows.length).toBeGreaterThan(20); // cegah lulus kosong: tabel, indeks, fungsi, tipe
    expect(rows.filter((r) => r.owner !== 'sys_boss')).toEqual([]);
    const { rows: secdef } = await admin.query(
      `select p.oid::regprocedure::text as fn from pg_proc p
        where p.pronamespace = 'pgboss'::regnamespace and p.prosecdef`,
    );
    expect(secdef).toEqual([]);
  });

  it('PLATFORM-007 AC4: hak app di pgboss persis tabel ADR-001 Amandemen 1 butir 2', async () => {
    const { rows: tablePrivs } = await admin.query<{ rel: string; priv: string }>(
      `select c.relname as rel, p.priv
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) as p(priv)
        where n.nspname = 'pgboss' and c.relkind in ('r','p','v','m','f')
          and case when p.priv in ('SELECT','INSERT','UPDATE','REFERENCES')
                   then has_any_column_privilege('app', c.oid, p.priv)
                   else has_table_privilege('app', c.oid, p.priv) end
        order by 1, 2`,
    );
    expect(tablePrivs).toEqual([
      { rel: 'job', priv: 'DELETE' },
      { rel: 'job', priv: 'INSERT' },
      { rel: 'job', priv: 'SELECT' },
      { rel: 'job', priv: 'UPDATE' },
      { rel: 'job_common', priv: 'DELETE' },
      { rel: 'job_common', priv: 'INSERT' },
      { rel: 'job_common', priv: 'SELECT' },
      { rel: 'job_common', priv: 'UPDATE' },
      { rel: 'queue', priv: 'SELECT' },
      { rel: 'version', priv: 'SELECT' },
    ]);
    const { rows: other } = await admin.query<{ what: string }>(
      `select 'sequence ' || c.relname as what from pg_class c
        where c.relnamespace = 'pgboss'::regnamespace and c.relkind = 'S'
          and (has_sequence_privilege('app', c.oid, 'USAGE') or has_sequence_privilege('app', c.oid, 'UPDATE'))
       union all
       select 'function ' || p.oid::regprocedure::text from pg_proc p
        where p.pronamespace = 'pgboss'::regnamespace
          and exists (select 1 from aclexplode(p.proacl) x where x.grantee = 'app'::regrole)
       union all
       select 'schema tanpa USAGE' where not has_schema_privilege('app', 'pgboss', 'USAGE')`,
    );
    expect(other).toEqual([]);
  });

  it('PLATFORM-007 AC4: app/sys_relay tanpa CREATE; sys_boss tanpa hak (baca/tulis/EXECUTE) di schema lain', async () => {
    const { rows: create } = await admin.query<{ who: string }>(
      `select r || ' ' || n.nspname as who from unnest(array['app','sys_relay']) r
         cross join pg_namespace n
        where n.nspname !~ '^pg_(temp|toast_temp)_' and has_schema_privilege(r, n.oid, 'CREATE')
       union all
       select r || ' database' from unnest(array['app','sys_relay','sys_boss']) r
        where has_database_privilege(r, current_database(), 'CREATE')`,
    );
    expect(create).toEqual([]);
    const { rows: boss } = await admin.query<{ what: string }>(
      `select 'schema ' || n.nspname as what from pg_namespace n
        where ${SCHEMA_FILTER} and n.nspname <> 'public'
          and (has_schema_privilege('sys_boss', n.oid, 'USAGE') or has_schema_privilege('sys_boss', n.oid, 'CREATE'))
       union all
       select 'table ' || n.nspname || '.' || c.relname || ' ' || p.priv
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) as p(priv)
        where ${SCHEMA_FILTER} and c.relkind in ('r','p','v','m','f')
          and case when p.priv in ('SELECT','INSERT','UPDATE','REFERENCES')
                   then has_any_column_privilege('sys_boss', c.oid, p.priv)
                   else has_table_privilege('sys_boss', c.oid, p.priv) end
       union all
       select 'sequence ' || n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where ${SCHEMA_FILTER} and c.relkind = 'S'
          and (has_sequence_privilege('sys_boss', c.oid, 'USAGE') or has_sequence_privilege('sys_boss', c.oid, 'UPDATE'))
       union all
       select 'function ' || p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where ${SCHEMA_FILTER} and has_function_privilege('sys_boss', p.oid, 'EXECUTE')
       union all
       select 'schema CREATE public' where has_schema_privilege('sys_boss', 'public', 'CREATE')`,
      [EXCLUDED_SCHEMAS],
    );
    expect(boss).toEqual([]);
  });

  it('M5: policy TO migrator hanya di tabel allowlist tanpa tenant_id', async () => {
    const { rows } = await admin.query<{ fqn: string; has_tenant: boolean }>(
      `select distinct n.nspname || '.' || c.relname as fqn,
              exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id'
                        and not a.attisdropped) as has_tenant
         from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
        where (select oid from pg_roles where rolname = 'migrator') = any(p.polroles)
        order by 1`,
    );
    // Pengecualian ber-review (Adendum 3 A.2, supervisor): migrator membaca HANYA baris audit sentinel UUID nol.
    const SENTINEL = 'platform.audit_log';
    expect(rows.map((r) => r.fqn)).toEqual([
      SENTINEL,
      'platform.platform_setting',
      'platform.tenant',
    ]);
    expect(
      rows.filter((r) => r.fqn !== SENTINEL && (r.has_tenant || !ALLOWLIST.includes(r.fqn))),
    ).toEqual([]);
    const { rows: sentinel } = await admin.query(
      `select policyname, cmd, roles::text[] as roles, qual from pg_policies
        where schemaname = 'platform' and tablename = 'audit_log' and 'migrator' = any(roles)`,
    );
    expect(sentinel).toEqual([
      {
        policyname: 'audit_sentinel_read',
        cmd: 'SELECT',
        roles: ['migrator'],
        qual: "(tenant_id = '00000000-0000-0000-0000-000000000000'::uuid)",
      },
    ]);
  });

  it('M8: role runtime (app, sys_relay, sys_fn, sys_boss) tanpa UPDATE/DELETE/TRUNCATE pada tabel append-only', async () => {
    // sys_boss (ADR-001 Amandemen 1) ikut diperiksa begitu role-nya dibuat; yang lain wajib ada.
    const { rows: roles } = await admin.query<{ rolname: string }>(
      `select rolname from pg_roles where rolname = any($1) order by 1`,
      [['app', 'sys_relay', 'sys_fn', 'sys_boss']],
    );
    const present = roles.map((r) => r.rolname);
    expect(present).toEqual(expect.arrayContaining(['app', 'sys_fn', 'sys_relay']));
    for (const fqn of APPEND_ONLY) {
      const { rows } = await admin.query<{
        role: string;
        upd: boolean;
        del: boolean;
        trunc: boolean;
      }>(
        `select r as role,
                has_any_column_privilege(r, $1::regclass, 'UPDATE') as upd,
                has_table_privilege(r, $1::regclass, 'DELETE') as del,
                has_table_privilege(r, $1::regclass, 'TRUNCATE') as trunc
           from unnest($2::text[]) as r order by 1`,
        [fqn, present],
      );
      expect({ fqn, rows }).toEqual({
        fqn,
        rows: present.map((role) => ({ role, upd: false, del: false, trunc: false })),
      });
    }
  });

  it('semua policy app di tabel tenant memakai platform.current_tenant_id() (USING + WITH CHECK)', async () => {
    const { rows } = await admin.query<{
      fqn: string;
      cmd: string;
      qual: string | null;
      chk: string | null;
    }>(
      `select pp.schemaname || '.' || pp.tablename || ':' || pp.policyname as fqn, pp.cmd,
              pp.qual, pp.with_check as chk
         from pg_policies pp
         join pg_class c on c.relname = pp.tablename
         join pg_namespace n on n.oid = c.relnamespace and n.nspname = pp.schemaname
        where 'app' = any(pp.roles)
          and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id'
                        and not a.attisdropped)
        order by 1`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(9);
    const uses = (e: string | null) =>
      e?.includes('current_tenant_id()') === true && !e.includes('current_setting');
    const bad = rows.filter(
      (r) => !uses(r.qual) || (['ALL', 'INSERT', 'UPDATE'].includes(r.cmd) && !uses(r.chk)),
    );
    expect(bad).toEqual([]);

    const { rows: fn } = await admin.query<{
      volatile: string;
      secdef: boolean;
      public_exec: boolean;
    }>(
      `select provolatile as volatile, prosecdef as secdef,
              p.proacl is null or exists (select 1 from aclexplode(p.proacl) x
                                           where x.grantee = 0 and x.privilege_type = 'EXECUTE') as public_exec
         from pg_proc p where p.oid = 'platform.current_tenant_id()'::regprocedure`,
    );
    expect(fn).toEqual([{ volatile: 's', secdef: false, public_exec: false }]);
  });
});
