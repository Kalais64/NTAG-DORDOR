// PLATFORM-007 AC4 (worker-grants): hak `app` di pgboss (ADR-001 Amandemen 1 butir 2) cukup untuk alur worker
// fetch → complete dan fail → retry → dead letter, tetapi tidak untuk DDL/pemeliharaan. Migrasi kepemilikan
// instalasi lama (milik migrator) ke sys_boss idempoten; jalur upgrade pg-boss membersihkan GRANT liar.
import { startTestDatabase } from '@seduhin/infra-postgres/testing';
import type { TestDatabase } from '@seduhin/infra-postgres/testing';
import type pg from 'pg';
import { PgBoss, getRollbackPlans } from 'pg-boss';
import type { ConstructorOptions } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PGBOSS_SCHEMA, runMigrations } from '../src/platform/db/migrate.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const Q = 'core-pos.grant-probe';
const quiet = (url: string, extra: ConstructorOptions = {}) =>
  new PgBoss({
    connectionString: url,
    schema: PGBOSS_SCHEMA,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
    persistQueueStats: false,
    ...extra,
  });

let h: Harness;
let admin: pg.Client;
let owner: PgBoss;
let relay: PgBoss;
let app: PgBoss;
let appClient: pg.Client;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  owner = quiet(h.db.url('sys_boss'));
  await owner.start();
  await owner.createQueue(`${Q}.dlq`);
  await owner.createQueue(Q, { retryLimit: 1, retryDelay: 0, deadLetter: `${Q}.dlq` });
  relay = quiet(h.db.url('sys_relay'), { max: 1 });
  app = quiet(h.db.url('app'));
  await relay.start();
  await app.start();
  appClient = await h.db.connect('app');
});
afterAll(async () => {
  for (const b of [app, relay, owner]) await b.stop({ graceful: false });
  await h.stop();
});

/**
 * GRANT eksplisit di schema pgboss untuk app, sys_relay, dan PUBLIC (schema, relasi, kolom, fungsi). EXECUTE PUBLIC
 * pada fungsi = bawaan Postgres (fungsi SECURITY INVOKER, dicek rls-catalog), jadi tidak dihitung.
 */
const pgbossGrants = async (c: pg.Client) =>
  (
    await c.query<{ g: string }>(
      `with acl as (
         select 'schema' as kind, n.nspname::text as obj, (aclexplode(n.nspacl)).* from pg_namespace n
          where n.nspname = 'pgboss'
         union all
         select 'rel', c.relname::text, (aclexplode(c.relacl)).* from pg_class c
          where c.relnamespace = 'pgboss'::regnamespace
         union all
         select 'col', c.relname || '.' || a.attname, (aclexplode(a.attacl)).* from pg_attribute a
           join pg_class c on c.oid = a.attrelid
          where c.relnamespace = 'pgboss'::regnamespace and a.attnum > 0 and not a.attisdropped
         union all
         select 'fn', p.oid::regprocedure::text, (aclexplode(p.proacl)).* from pg_proc p
          where p.pronamespace = 'pgboss'::regnamespace)
       select kind || ' ' || obj || ' ' || case when grantee = 0 then 'PUBLIC' else grantee::regrole::text end
              || ' ' || privilege_type as g
         from acl where (grantee = 0 and not (kind = 'fn' and privilege_type = 'EXECUTE'))
                     or grantee in ('app'::regrole, 'sys_relay'::regrole)
`,
    )
  ).rows
    .map((r) => r.g)
    .sort();

/** ADR-001 Amandemen 1: butir 1 (sys_relay) dan butir 2 (app); tanpa GRANT PUBLIC, tanpa fungsi. */
const AMENDMENT_1 = [
  'col job.id sys_relay SELECT',
  'col job_common.id sys_relay SELECT',
  ...['job', 'job_common'].flatMap((t) => [
    ...['DELETE', 'INSERT', 'SELECT', 'UPDATE'].map((p) => `rel ${t} app ${p}`),
    `rel ${t} sys_relay INSERT`,
  ]),
  ...['queue', 'version'].flatMap((t) => [`rel ${t} app SELECT`, `rel ${t} sys_relay SELECT`]),
  'schema pgboss app USAGE',
  'schema pgboss sys_relay USAGE',
].sort();

/** Objek pgboss (schema, relasi, fungsi, tipe) yang bukan milik sys_boss. */
const notOwnedBySysBoss = async (c: pg.Client) =>
  Number(
    (
      await c.query<{ n: number }>(
        `select (select count(*) from pg_class where relnamespace = 'pgboss'::regnamespace
                   and relowner <> 'sys_boss'::regrole)
              + (select count(*) from pg_proc where pronamespace = 'pgboss'::regnamespace
                   and proowner <> 'sys_boss'::regrole)
              + (select count(*) from pg_type where typnamespace = 'pgboss'::regnamespace
                   and typowner <> 'sys_boss'::regrole)
              + (select count(*) from pg_namespace where nspname = 'pgboss'
                   and nspowner <> 'sys_boss'::regrole) as n`,
      )
    ).rows[0]?.n,
  );

const state = async (id: string) =>
  (
    await admin.query<{ state: string; retry_count: number }>(
      `select state, retry_count from pgboss.job where id = $1`,
      [id],
    )
  ).rows[0];

describe('AC4 hak worker app di pgboss (worker-grants)', () => {
  it('login app: fetch → complete', async () => {
    const id = await relay.send(Q, { eventId: uuidv7(), tenantId: uuidv7() });
    const [job] = await app.fetch(Q);
    expect(job?.id).toBe(id);
    await app.complete(Q, job?.id ?? '');
    expect(await state(id ?? '')).toEqual({ state: 'completed', retry_count: 0 });
  });

  it('login app: fail → retry → fail → dead letter', async () => {
    const eventId = uuidv7();
    const id = (await relay.send(Q, { eventId, tenantId: uuidv7() })) ?? '';
    const [first] = await app.fetch(Q);
    await app.fail(Q, first?.id ?? '', { message: 'x' });
    expect(await state(id)).toMatchObject({ state: 'retry' });
    const [second] = await app.fetch(Q);
    expect(second?.id).toBe(id);
    await app.fail(Q, id, { message: 'x' });
    expect(await state(id)).toEqual({ state: 'failed', retry_count: 1 });
    const { rows } = await admin.query(
      `select name, data->>'eventId' as event from pgboss.job where name = $1`,
      [`${Q}.dlq`],
    );
    expect(rows).toEqual([{ name: `${Q}.dlq`, event: eventId }]);
  });

  it('login app: tanpa createQueue, DDL, TRUNCATE, tulis queue/schedule', async () => {
    await expect(app.createQueue('core-pos.liar')).rejects.toMatchObject({ code: '42501' });
    for (const stmt of [
      `create table pgboss.liar (id int)`,
      `truncate pgboss.job`,
      `drop table pgboss.job_common`,
      `delete from pgboss.queue`,
      `update pgboss.version set cron_on = now()`,
      `select * from pgboss.schedule`,
      `alter table pgboss.job disable row level security`,
    ])
      expect({ stmt, code: await sqlState(appClient.query(stmt)) }).toEqual({
        stmt,
        code: '42501',
      });
  });
});

describe('AC4 migrasi kepemilikan instalasi lama (worker-grants)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await startTestDatabase();
  });
  afterAll(async () => {
    await db.stop();
  });

  it('pgboss terpasang sebagai migrator → runMigrations (2×) memindahkan semua objek ke sys_boss', async () => {
    const legacy = new PgBoss({
      connectionString: db.url('migrator'),
      schema: PGBOSS_SCHEMA,
      supervise: false,
      schedule: false,
      registerInstance: false,
    });
    await legacy.start();
    await legacy.createQueue('core-pos.lama');
    await legacy.stop({ graceful: false });
    const sa = await db.connect('admin');
    expect(await notOwnedBySysBoss(sa)).toBeGreaterThan(10); // instalasi lama memang milik migrator
    await runMigrations(db.url('migrator'));
    await runMigrations(db.url('migrator'));
    expect(await notOwnedBySysBoss(sa)).toBe(0);
    const { rows } = await sa.query(`select name from pgboss.queue`);
    expect(rows).toEqual([{ name: 'core-pos.lama' }]); // data queue lama utuh
  });
});

describe('AC4 jalur upgrade pg-boss (worker-grants)', () => {
  let db: TestDatabase;
  let sa: pg.Client;
  beforeAll(async () => {
    db = await startTestDatabase();
    await runMigrations(db.url('migrator'));
    sa = await db.connect('admin');
  });
  afterAll(async () => {
    await db.stop();
  });

  it('versi pgboss diturunkan + GRANT liar → runMigrations: versi terbaru, hak persis Amandemen 1, milik sys_boss', async () => {
    const version = async () =>
      Number((await sa.query<{ v: string }>(`select version as v from pgboss.version`)).rows[0]?.v);
    const latest = await version();
    const fresh = await pgbossGrants(sa);
    expect(fresh).toEqual(AMENDMENT_1); // titik awal = hak persis (rls-catalog memeriksa sisi has_*_privilege)

    // Instalasi versi lama: rollback resmi pg-boss dua versi, dijalankan pemiliknya.
    await sa.query('SET ROLE sys_boss');
    for (const v of [latest, latest - 1]) await sa.query(getRollbackPlans(PGBOSS_SCHEMA, v));
    await sa.query('RESET ROLE');
    expect(await version()).toBe(latest - 2);
    for (const stmt of [
      `GRANT ALL ON pgboss.schedule TO app`,
      `GRANT TRUNCATE ON pgboss.job TO sys_relay`,
      `GRANT UPDATE (name), REFERENCES (name) ON pgboss.queue TO app`,
      `GRANT SELECT (data) ON pgboss.job TO sys_relay`,
      `GRANT SELECT ON pgboss.version TO PUBLIC`,
      `GRANT CREATE ON SCHEMA pgboss TO app, sys_relay`,
      `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO app`,
    ])
      await sa.query(stmt);
    expect(await pgbossGrants(sa)).not.toEqual(fresh);

    await runMigrations(db.url('migrator'));

    expect(await version()).toBe(latest);
    expect(await pgbossGrants(sa)).toEqual(fresh);
    expect(await notOwnedBySysBoss(sa)).toBe(0);
    const { rows } = await sa.query(
      `select r || ' ' || p as liar from unnest(array['app','sys_relay']) r
         cross join unnest(array['CREATE']) p where has_schema_privilege(r, 'pgboss', p)`,
    );
    expect(rows).toEqual([]);
  });
});
