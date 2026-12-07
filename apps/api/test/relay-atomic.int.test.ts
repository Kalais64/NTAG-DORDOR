// AC4 PLATFORM-001 (ADR-001 §7): sebagai sys_relay, isi seq + published_at dan boss.send({ db }) dalam SATU
// transaksi → commit/rollback atomik. Hanya kemampuan role + transaksi; loop relay di luar scope.
import type pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PGBOSS_SCHEMA } from '../src/platform/db/migrate.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { A, B, FIXTURES, insertRow, sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const QUEUE = 'outbox.test-handler';

let h: Harness;
let admin: pg.Client;
let relay: pg.Client;
let boss: PgBoss;

async function pendingEvent(): Promise<string> {
  const id = uuidv7();
  const make = FIXTURES['platform.outbox_event'];
  if (!make) throw new Error('fixture');
  await h.tenantDb.withTenant(forSeed(A.tenant), (tx) =>
    insertRow(tx, 'platform.outbox_event', { ...make(A, 1), id, type: 'OrderPaid' }),
  );
  return id;
}

/** Satu transaksi relay; `end` = COMMIT atau ROLLBACK. */
async function publish(eventId: string, end: 'COMMIT' | 'ROLLBACK'): Promise<string | null> {
  await relay.query('BEGIN');
  try {
    const { rowCount } = await relay.query(
      `update platform.outbox_event set seq = nextval('platform.outbox_event_seq'), published_at = now()
        where id = $1 and seq is null`,
      [eventId],
    );
    expect(rowCount).toBe(1);
    const jobId = await boss.send(
      QUEUE,
      { eventId, tenantId: A.tenant },
      { db: { executeSql: (text, values) => relay.query(text, values) } },
    );
    await relay.query(end);
    return jobId;
  } catch (err) {
    await relay.query('ROLLBACK');
    throw err;
  }
}

async function state(eventId: string) {
  const ev = await admin.query<{ seq: string | null; published: boolean }>(
    'select seq::text as seq, published_at is not null as published from platform.outbox_event where id = $1',
    [eventId],
  );
  const jobs = await admin.query<{ n: number }>(
    `select count(*)::int as n from ${PGBOSS_SCHEMA}.job where name = $1 and data->>'eventId' = $2`,
    [QUEUE, eventId],
  );
  return { ...ev.rows[0], jobs: jobs.rows[0]?.n };
}

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
  // Queue dibuat pemilik schema pg-boss (sys_boss, ADR-001 Amandemen 1), bukan relay.
  const owner = new PgBoss({
    connectionString: h.db.url('sys_boss'),
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  await owner.start();
  await owner.createQueue(QUEUE);
  await owner.stop({ graceful: false });

  relay = await h.db.connect('sys_relay');
  boss = new PgBoss({
    connectionString: h.db.url('sys_relay'),
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  await boss.start();
});
afterAll(async () => {
  await boss.stop({ graceful: false });
  await h.stop();
});

describe('AC4 relay atomik (relay-atomic)', () => {
  it('commit → seq + published_at terisi dan job ada', async () => {
    const id = await pendingEvent();
    const jobId = await publish(id, 'COMMIT');
    expect(jobId).toEqual(expect.any(String));
    const s = await state(id);
    expect({ ...s, seq: /^\d+$/.test(s.seq ?? '') }).toEqual({
      seq: true,
      published: true,
      jobs: 1,
    });
  });

  it('rollback → seq kosong dan tidak ada job', async () => {
    const id = await pendingEvent();
    await publish(id, 'ROLLBACK');
    expect(await state(id)).toEqual({ seq: null, published: false, jobs: 0 });
  });

  it('sys_relay membaca outbox lintas tenant, tetapi tidak bisa membaca tabel bisnis', async () => {
    const { rows } = await relay.query<{ tenant_id: string }>(
      'select distinct tenant_id from platform.outbox_event',
    );
    expect(new Set(rows.map((r) => r.tenant_id))).toEqual(new Set([A.tenant, B.tenant]));
    expect(await sqlState(relay.query('select * from iam.outlet'))).toBe('42501');
    expect(await sqlState(relay.query('update platform.outbox_event set payload = $1', [{}]))).toBe(
      '42501',
    );
  });
});
