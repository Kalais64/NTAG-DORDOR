// PLATFORM-012 (AC1, AC2, AC3): job pemeliharaan pembersihan `iam.auth_session` & `platform.account_login_grant`.
// Diuji di Postgres asli (role non-superuser `app`, `sys_fn`, `sys_boss`) termasuk RLS, keutuhan family, batching,
// isolasi audit, dan penjadwalan pg-boss di `OutboxWorkerHost`.
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PGBOSS_SCHEMA } from '../src/platform/db/migrate.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import {
  MAINTENANCE_RETRY_LIMIT,
  OutboxWorkerHost,
  PURGE_AUTH_CRON,
  PURGE_AUTH_QUEUE,
  PURGE_AUTH_TZ,
  createPurgeAuthJob,
  dlqName,
  purgeAuthJob,
} from '../src/platform/jobs/index.js';
import { purgeAuthSessions } from '../src/platform/jobs/maintenance/purge-auth.js';
import { OutboxHandlerRegistry } from '../src/platform/outbox/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Db } from '../src/platform/tenancy/index.js';
import { A, B, adminInsert, sqlState, startHarness } from './support.js';
import type { Harness, TenantIds } from './support.js';
import { FAST, TEST_CATALOG, waitFor } from './worker-support.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR_MS);
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS);
const hashHex = () => (uuidv7() + uuidv7()).replaceAll('-', '');

let h: Harness;
let admin: pg.Client;
let appDb: Db;

const quietLogger = { log: () => undefined, error: () => undefined };

interface SessionRowSpec {
  id?: string;
  tenant: TenantIds;
  familyId: string;
  status?: 'active' | 'rotated' | 'revoked';
  familyExpiresAt: Date;
  expiresAt?: Date;
  rotatedAt?: Date | null;
  revokedAt?: Date | null;
}

async function seedSession(spec: SessionRowSpec): Promise<string> {
  const id = spec.id ?? uuidv7();
  const status = spec.status ?? 'active';
  await adminInsert(admin, 'iam.auth_session', {
    id,
    tenant_id: spec.tenant.tenant,
    user_id: spec.tenant.user,
    device_id: uuidv7(),
    kind: 'pos_pin',
    family_id: spec.familyId,
    refresh_token_hash: hashHex(),
    status,
    rotated_at: status === 'rotated' ? (spec.rotatedAt ?? daysAgo(32)) : null,
    expires_at: spec.expiresAt ?? spec.familyExpiresAt,
    family_expires_at: spec.familyExpiresAt,
    revoked_at: status === 'revoked' ? (spec.revokedAt ?? daysAgo(32)) : null,
  });
  return id;
}

async function seedGrant(opts: {
  accountId?: string;
  kind?: 'challenge' | 'ticket';
  expiresAt: Date;
  consumedAt?: Date | null;
}): Promise<string> {
  const id = uuidv7();
  await adminInsert(admin, 'platform.account_login_grant', {
    id,
    kind: opts.kind ?? 'challenge',
    account_id: opts.accountId ?? A.account,
    expires_at: opts.expiresAt,
    consumed_at: opts.consumedAt ?? null,
  });
  return id;
}

async function remainingSessionIds(): Promise<string[]> {
  const { rows } = await admin.query<{ id: string }>(`select id from iam.auth_session order by id`);
  return rows.map((r) => r.id);
}

async function remainingGrantIds(): Promise<string[]> {
  const { rows } = await admin.query<{ id: string }>(
    `select id from platform.account_login_grant order by id`,
  );
  return rows.map((r) => r.id);
}

interface PurgeAuditRow {
  tenant_id: string;
  outlet_id: string | null;
  actor_user_id: string | null;
  actor_device_id: string | null;
  actor_label: string | null;
  action: string;
  result: string;
  entity_type: string;
  entity_id: string;
  after: { deleted: number; run_id: string };
}

async function purgeAudits(): Promise<PurgeAuditRow[]> {
  const { rows } = await admin.query<PurgeAuditRow>(
    `select tenant_id, outlet_id, actor_user_id, actor_device_id, actor_label, action, result,
            entity_type, entity_id, after
       from platform.audit_log
      where action = 'auth_session.purge'
      order by tenant_id, occurred_at`,
  );
  return rows;
}

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
  appDb = drizzle({ client: h.appPool });
});

afterAll(async () => {
  await admin.end();
  await h.stop();
});

beforeEach(async () => {
  await admin.query(`delete from iam.auth_session`);
  await admin.query(`delete from platform.account_login_grant`);
  await admin.query(`delete from platform.audit_log where action = 'auth_session.purge'`);
});

describe('AC1 pembersihan sesi & keutuhan family (PLATFORM-012)', () => {
  it('purge-auth.sessions: menghapus family mati lintas tenant, menjaga yang belum layak, audit per tenant & idempoten', async () => {
    const f1 = uuidv7();
    const f2 = uuidv7();
    const f3 = uuidv7();
    const fB = uuidv7();

    // Tenant A: F1 kedaluwarsa 31 hari lalu (3 baris), F2 revoked 29 hari lalu, F3 aktif.
    await seedSession({ tenant: A, familyId: f1, status: 'rotated', familyExpiresAt: daysAgo(31) });
    await seedSession({ tenant: A, familyId: f1, status: 'rotated', familyExpiresAt: daysAgo(31) });
    await seedSession({ tenant: A, familyId: f1, status: 'active', familyExpiresAt: daysAgo(31) });
    const keepF2 = await seedSession({
      tenant: A,
      familyId: f2,
      status: 'revoked',
      familyExpiresAt: daysFromNow(1),
      revokedAt: daysAgo(29),
    });
    const keepF3 = await seedSession({
      tenant: A,
      familyId: f3,
      status: 'active',
      familyExpiresAt: daysFromNow(1),
    });

    // Tenant B: family revoked 40 hari lalu (2 baris).
    await seedSession({
      tenant: B,
      familyId: fB,
      status: 'revoked',
      familyExpiresAt: daysFromNow(5),
      revokedAt: daysAgo(40),
    });
    await seedSession({
      tenant: B,
      familyId: fB,
      status: 'revoked',
      familyExpiresAt: daysFromNow(5),
      revokedAt: daysAgo(40),
    });

    const runId1 = uuidv7();
    const first = await purgeAuthJob.run(appDb, runId1, quietLogger);
    expect(first.counts).toEqual({ authSessions: 5, loginGrants: 0 });
    expect(await remainingSessionIds()).toEqual([keepF2, keepF3].sort());

    const audits = await purgeAudits();
    expect(audits).toHaveLength(2);
    expect(audits).toEqual(
      expect.arrayContaining([
        {
          tenant_id: A.tenant,
          outlet_id: null,
          actor_user_id: null,
          actor_device_id: null,
          actor_label: 'job:purge-auth',
          action: 'auth_session.purge',
          result: 'ok',
          entity_type: 'tenant',
          entity_id: A.tenant,
          after: { deleted: 3, run_id: runId1 },
        },
        {
          tenant_id: B.tenant,
          outlet_id: null,
          actor_user_id: null,
          actor_device_id: null,
          actor_label: 'job:purge-auth',
          action: 'auth_session.purge',
          result: 'ok',
          entity_type: 'tenant',
          entity_id: B.tenant,
          after: { deleted: 2, run_id: runId1 },
        },
      ]),
    );

    // Run kedua: idempoten (0 terhapus, tanpa audit baru).
    const second = await purgeAuthJob.run(appDb, uuidv7(), quietLogger);
    expect(second.counts).toEqual({ authSessions: 0, loginGrants: 0 });
    expect(await purgeAudits()).toHaveLength(2);
  });

  it('purge-auth.family-whole: family campuran tidak disentuh; batch=1 menghapus seluruh baris family dalam satu panggilan', async () => {
    const f4 = uuidv7();
    // F4 (tenant A): 2 baris revoked 31 hari lalu + 1 baris revoked 29 hari lalu → satu family tidak boleh terpotong.
    const f4a = await seedSession({
      tenant: A,
      familyId: f4,
      status: 'revoked',
      familyExpiresAt: daysFromNow(1),
      revokedAt: daysAgo(31),
    });
    const f4b = await seedSession({
      tenant: A,
      familyId: f4,
      status: 'revoked',
      familyExpiresAt: daysFromNow(1),
      revokedAt: daysAgo(31),
    });
    const f4c = await seedSession({
      tenant: A,
      familyId: f4,
      status: 'revoked',
      familyExpiresAt: daysFromNow(1),
      revokedAt: daysAgo(29),
    });

    const mixRes = await purgeAuthJob.run(appDb, uuidv7(), quietLogger);
    expect(mixRes.counts).toEqual({ authSessions: 0, loginGrants: 0 });
    expect(await remainingSessionIds()).toEqual([f4a, f4b, f4c].sort());
    expect(await purgeAudits()).toEqual([]);

    // batch=1 (family) dengan F1 3 baris & F5 2 baris: satu panggilan menghapus 1 family utuh (3 baris F1).
    const f1 = '00000000-0000-7000-8000-000000000001';
    const f5 = '00000000-0000-7000-8000-000000000002';
    await seedSession({ tenant: A, familyId: f1, status: 'rotated', familyExpiresAt: daysAgo(31) });
    await seedSession({ tenant: A, familyId: f1, status: 'rotated', familyExpiresAt: daysAgo(31) });
    await seedSession({ tenant: A, familyId: f1, status: 'active', familyExpiresAt: daysAgo(31) });
    const f5a = await seedSession({
      tenant: B,
      familyId: f5,
      status: 'revoked',
      familyExpiresAt: daysFromNow(1),
      revokedAt: daysAgo(40),
    });
    const f5b = await seedSession({
      tenant: B,
      familyId: f5,
      status: 'revoked',
      familyExpiresAt: daysFromNow(1),
      revokedAt: daysAgo(40),
    });

    const deletedBatch1 = await purgeAuthSessions(appDb, uuidv7(), 1);
    expect(deletedBatch1).toBe(3); // seluruh 3 baris F1 terhapus dalam 1 panggilan
    expect(await remainingSessionIds()).toEqual([f4a, f4b, f4c, f5a, f5b].sort());

    const deletedBatch2 = await purgeAuthSessions(appDb, uuidv7(), 1);
    expect(deletedBatch2).toBe(2); // family berikutnya (F5) terhapus utuh
    expect(await remainingSessionIds()).toEqual([f4a, f4b, f4c].sort());
  });
});

describe('AC2 pembersihan grant login & batching (PLATFORM-012)', () => {
  it('purge-auth.grants: hanya hapus grant kedaluwarsa > 1 hari (terkonsumsi maupun belum), tanpa audit', async () => {
    await seedGrant({ expiresAt: daysAgo(2), consumedAt: null });
    await seedGrant({ expiresAt: daysAgo(2), consumedAt: daysAgo(2), kind: 'ticket' });
    const keep1hUnconsumed = await seedGrant({ expiresAt: hoursAgo(1), consumedAt: null });
    const keep1hConsumed = await seedGrant({
      expiresAt: hoursAgo(1),
      consumedAt: hoursAgo(1),
      kind: 'ticket',
    });
    const keepActive = await seedGrant({ expiresAt: daysFromNow(1), consumedAt: null });

    const res = await purgeAuthJob.run(appDb, uuidv7(), quietLogger);
    expect(res.counts).toEqual({ authSessions: 0, loginGrants: 2 });
    expect(await remainingGrantIds()).toEqual(
      [keep1hUnconsumed, keep1hConsumed, keepActive].sort(),
    );
    expect(await purgeAudits()).toEqual([]);
  });

  it('purge-auth.batching: batch=2 atas 5 grant layak → mengulang hingga 0 dan menghapus kelimanya', async () => {
    for (let i = 0; i < 5; i++) {
      await seedGrant({ expiresAt: daysAgo(2 + i), consumedAt: i % 2 === 0 ? null : daysAgo(2) });
    }
    const executeSpy = vi.spyOn(appDb, 'execute');
    try {
      const res = await createPurgeAuthJob(2).run(appDb, uuidv7(), quietLogger);
      expect(res.counts).toEqual({ authSessions: 0, loginGrants: 5 });
      expect(await remainingGrantIds()).toEqual([]);
      // 1× purge_auth_sessions (0) + 4× purge_login_grants (2, 2, 1, 0) = 5 panggilan.
      expect(executeSpy).toHaveBeenCalledTimes(5);
    } finally {
      executeSpy.mockRestore();
    }
  });
});

describe('AC3 keamanan & isolasi (PLATFORM-012)', () => {
  it('purge-auth.security: app tanpa DELETE, policy sys_fn menolak baris belum layak, menolak withTenant, isolasi audit', async () => {
    const liveSessionId = await seedSession({
      tenant: A,
      familyId: uuidv7(),
      status: 'active',
      familyExpiresAt: daysFromNow(1),
    });
    const recentRevokedId = await seedSession({
      tenant: A,
      familyId: uuidv7(),
      status: 'revoked',
      familyExpiresAt: daysFromNow(1),
      revokedAt: daysAgo(29),
    });
    const recentGrantId = await seedGrant({ expiresAt: hoursAgo(1), consumedAt: null });

    // 1. Role app tidak boleh DELETE langsung pada iam.auth_session maupun platform.account_login_grant.
    const appDelSession = h.tenantDb.withTenant(forSeed(A.tenant), (tx) =>
      tx.execute(sql`delete from iam.auth_session`),
    );
    expect(await sqlState(appDelSession)).toBe('42501');
    const appDelGrant = appDb.execute(sql`delete from platform.account_login_grant`);
    expect(await sqlState(appDelGrant)).toBe('42501');

    // 2. Role sys_fn menghapus baris yang belum layak lewat SQL lain → policy DELETE menolak (0 baris).
    await admin.query('begin');
    try {
      await admin.query('set local role sys_fn');
      const r1 = await admin.query(`delete from iam.auth_session`);
      expect(r1.rowCount).toBe(0);
      const r2 = await admin.query(`delete from platform.account_login_grant`);
      expect(r2.rowCount).toBe(0);
    } finally {
      await admin.query('rollback');
    }
    expect(await remainingSessionIds()).toEqual([liveSessionId, recentRevokedId].sort());
    expect(await remainingGrantIds()).toEqual([recentGrantId]);

    // 3. Kedua fungsi menolak bila dipanggil di dalam withTenant(A) (app.tenant_id terisi).
    const runId = uuidv7();
    expect(
      await sqlState(
        h.tenantDb.withTenant(forSeed(A.tenant), (tx) =>
          tx.execute(sql`select platform.purge_auth_sessions(10, ${runId}::uuid)`),
        ),
      ),
    ).toBe('42501');
    expect(
      await sqlState(
        h.tenantDb.withTenant(forSeed(A.tenant), (tx) =>
          tx.execute(sql`select platform.purge_login_grants(10)`),
        ),
      ),
    ).toBe('42501');

    // 4. Isolasi audit lintas tenant: audit purge tenant A terlihat withTenant(A), tidak terlihat withTenant(B).
    await seedSession({
      tenant: A,
      familyId: uuidv7(),
      status: 'active',
      familyExpiresAt: daysAgo(35),
    });
    const res = await purgeAuthJob.run(appDb, runId, quietLogger);
    expect(res.counts.authSessions).toBe(1);

    const visibleA = await h.tenantDb.withTenant(forSeed(A.tenant), (tx) =>
      tx.execute<{ tenant_id: string; after: { deleted: number; run_id: string } }>(
        sql`select tenant_id, after from platform.audit_log where action = 'auth_session.purge'`,
      ),
    );
    expect(visibleA.rows).toEqual([{ tenant_id: A.tenant, after: { deleted: 1, run_id: runId } }]);

    const visibleB = await h.tenantDb.withTenant(forSeed(B.tenant), (tx) =>
      tx.execute(sql`select id from platform.audit_log where action = 'auth_session.purge'`),
    );
    expect(visibleB.rows).toEqual([]);
  });
});

describe('penjadwalan & worker pg-boss (PLATFORM-012)', () => {
  it('mendaftarkan jadwal maintenance.purge-auth (15 3 * * * Asia/Jakarta) idempoten dan worker app memproses job dengan run_id = job.id', async () => {
    await seedSession({
      tenant: A,
      familyId: uuidv7(),
      status: 'active',
      familyExpiresAt: daysAgo(35),
    });
    await seedGrant({ expiresAt: daysAgo(2) });

    const host = new OutboxWorkerHost(
      h.tenantDb,
      new OutboxHandlerRegistry(),
      { app: h.db.url('app'), boss: h.db.url('sys_boss') },
      () => [],
      FAST,
      { catalog: TEST_CATALOG },
      { db: appDb },
    );
    const sender = new PgBoss({
      connectionString: h.db.url('sys_boss'),
      schema: PGBOSS_SCHEMA,
      migrate: false,
      supervise: false,
      schedule: false,
      registerInstance: false,
      persistQueueStats: false,
    });
    try {
      await host.onModuleInit();
      await host.onApplicationBootstrap();

      const { rows: schedules } = await admin.query<{
        name: string;
        cron: string;
        timezone: string;
      }>(`select name, cron, timezone from pgboss.schedule where name = $1`, [PURGE_AUTH_QUEUE]);
      expect(schedules).toEqual([
        { name: PURGE_AUTH_QUEUE, cron: PURGE_AUTH_CRON, timezone: PURGE_AUTH_TZ },
      ]);

      const { rows: queues } = await admin.query<{
        name: string;
        retry_limit: number;
        retry_backoff: boolean;
        dead_letter: string | null;
        partition: boolean;
      }>(
        `select name, retry_limit, retry_backoff, dead_letter, partition
           from pgboss.queue where name in ($1, $2) order by name`,
        [PURGE_AUTH_QUEUE, dlqName(PURGE_AUTH_QUEUE)],
      );
      expect(queues).toEqual([
        {
          name: PURGE_AUTH_QUEUE,
          retry_limit: MAINTENANCE_RETRY_LIMIT,
          retry_backoff: true,
          dead_letter: dlqName(PURGE_AUTH_QUEUE),
          partition: false,
        },
        expect.objectContaining({
          name: dlqName(PURGE_AUTH_QUEUE),
          dead_letter: null,
          partition: false,
        }),
      ]);

      await sender.start();
      const jobId = await sender.send(PURGE_AUTH_QUEUE, {});
      expect(jobId).toBeTruthy();

      const done = await waitFor(
        async () =>
          (
            await admin.query<{ state: string; output: unknown }>(
              `select state, output from pgboss.job where id = $1`,
              [jobId],
            )
          ).rows[0],
        (r) => r?.state === 'completed',
      );
      expect(done).toEqual({ state: 'completed', output: { authSessions: 1, loginGrants: 1 } });
      expect(await remainingSessionIds()).toEqual([]);
      expect(await remainingGrantIds()).toEqual([]);
      expect(await purgeAudits()).toEqual([
        expect.objectContaining({
          tenant_id: A.tenant,
          actor_label: 'job:purge-auth',
          after: { deleted: 1, run_id: jobId },
        }),
      ]);
    } finally {
      await sender.stop({ graceful: false });
      await host.onApplicationShutdown();
    }
  });
});
