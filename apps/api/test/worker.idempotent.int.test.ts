// PLATFORM-007 AC1 (worker.idempotent): event terbit lewat relay, job yang sama dikirim 3× ke dua worker paralel →
// efek tepat 1×, processed_event 1 baris; handler kedua pada event yang sama berjalan sendiri.
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { OutboxWorkerHost } from '../src/platform/jobs/index.js';
import { runOutboxJob } from '../src/platform/jobs/run-job.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { A, startHarness } from './support.js';
import type { Harness } from './support.js';
import {
  ECHO,
  addShiftOpened,
  counts,
  echo,
  startRelay,
  startWorker,
  waitFor,
} from './worker-support.js';
import type { Probe } from './worker-support.js';

const ECHO2 = 'core-pos.test-echo-2';
let h: Harness;
let admin: pg.Client;
const hosts: OutboxWorkerHost[] = [];

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  for (const host of hosts) await host.onApplicationShutdown();
  await h.stop();
});

describe('AC1 handler idempoten (worker.idempotent)', () => {
  it('relay + job sama 3× di dua worker → efek 1×, processed_event 1; handler kedua jalan sendiri', async () => {
    const p1: Probe = { attempts: 0, steps: ['slow'] };
    const p2: Probe = { attempts: 0, steps: ['ok'] };
    const w1 = await startWorker(h, [echo(p1), echo(p2, ECHO2)]);
    const w2 = await startWorker(h, [echo(p1)]); // worker kedua pada queue yang sama
    hosts.push(w1.host, w2.host);
    const relay = await startRelay(h, w1.registry);
    try {
      const eventId = await addShiftOpened(h, A);
      await relay.publish(); // event baru + fixture harness → job per handler (ECHO, ECHO2)
      for (let i = 0; i < 2; i++) await relay.boss.send(ECHO, { eventId, tenantId: A.tenant }); // job dikirim ulang

      const done = (s: string[] | null) => s?.length === 3 && s.every((x) => x === 'completed');
      const c1 = await waitFor(
        () => counts(admin, eventId),
        (c) => done(c.states),
      );
      expect(c1.states).toEqual(['completed', 'completed', 'completed']);
      const c2 = await waitFor(
        () => counts(admin, eventId, ECHO2),
        (c) => c.states?.[0] === 'completed',
      );

      expect(await counts(admin, eventId)).toMatchObject({ effects: 1, processed: 1, dlq: 0 });
      expect(p1.attempts).toBe(1); // ulangan berhenti di processed_event, handler tidak dipanggil
      expect(c2).toMatchObject({ effects: 1, processed: 1, dlq: 0, states: ['completed'] });
      expect(p2.attempts).toBe(1);
    } finally {
      await relay.stop();
    }
  });

  it('tiga percobaan bersamaan pada event sama (dua pool) → tepat satu efek, sisanya duplicate', async () => {
    const pool2 = new pg.Pool({ connectionString: h.db.url('app'), max: 2 });
    try {
      const db2 = new TenantDb(drizzle({ client: pool2 }));
      const probe: Probe = { attempts: 0, steps: ['slow'] };
      const handler = echo(probe, 'core-pos.test-race');
      const eventId = await addShiftOpened(h, A);
      const data = { eventId, tenantId: A.tenant };
      const runs = await Promise.all([
        runOutboxJob(h.tenantDb, handler, data),
        runOutboxJob(db2, handler, data),
        runOutboxJob(db2, handler, data),
      ]);
      expect(runs.sort()).toEqual(['done', 'duplicate', 'duplicate']);
      expect(probe.attempts).toBe(1);
      expect(await counts(admin, eventId, 'core-pos.test-race')).toMatchObject({
        effects: 1,
        processed: 1,
      });
    } finally {
      await pool2.end();
    }
  });
});
