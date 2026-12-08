// PLATFORM-007 AC5 (worker.restart): proses API mati saat job aktif (job sudah di-fetch, tidak pernah selesai) →
// pemeliharaan `sys_boss` mengedarkan ulang job kedaluwarsa, worker setelah restart menyelesaikannya tepat 1×;
// handler lama yang "bangun" belakangan berhenti di processed_event.
import { PgBoss } from 'pg-boss';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PGBOSS_SCHEMA } from '../src/platform/db/migrate.js';
import { OutboxWorkerHost } from '../src/platform/jobs/index.js';
import { runOutboxJob } from '../src/platform/jobs/run-job.js';
import { OutboxHandlerRegistry } from '../src/platform/outbox/index.js';
import { A, startHarness } from './support.js';
import type { Harness } from './support.js';
import {
  ECHO,
  FAST,
  TEST_CATALOG,
  addShiftOpened,
  counts,
  echo,
  fastForwardRetries,
  startRelay,
  waitFor,
} from './worker-support.js';
import type { Probe } from './worker-support.js';

let h: Harness;
let admin: pg.Client;

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

describe('AC5 restart saat job aktif (worker.restart)', () => {
  it('job kedaluwarsa dipulihkan pemeliharaan sys_boss dan selesai tepat 1×', async () => {
    const probe: Probe = { attempts: 0, steps: ['ok'] };
    const handler = echo(probe);
    const host = new OutboxWorkerHost(
      h.tenantDb,
      new OutboxHandlerRegistry(),
      { app: h.db.url('app'), boss: h.db.url('sys_boss') },
      () => [handler],
      { ...FAST, expireInSeconds: 1 },
      { catalog: TEST_CATALOG },
    );
    const relay = await startRelay(h, new OutboxHandlerRegistry());
    const stopFastForward = fastForwardRetries(await h.db.connect('admin'));
    try {
      await host.onModuleInit(); // queue + pemeliharaan sys_boss; worker belum jalan
      const eventId = await addShiftOpened(h, A);
      const data = { eventId, tenantId: A.tenant };
      await relay.boss.send(ECHO, data);

      // Proses lama: worker `app` mengambil job lalu mati tanpa complete/fail.
      const crashed = new PgBoss({
        connectionString: h.db.url('app'),
        schema: PGBOSS_SCHEMA,
        migrate: false,
        supervise: false,
        schedule: false,
        registerInstance: false,
        persistQueueStats: false,
      });
      await crashed.start();
      expect(await crashed.fetch(ECHO)).toHaveLength(1);
      await crashed.stop({ graceful: false });
      expect((await counts(admin, eventId)).states).toEqual(['active']);

      await host.onApplicationBootstrap(); // "restart"
      const c = await waitFor(
        () => counts(admin, eventId),
        (x) => x.states?.[0] === 'completed',
      );
      expect(c).toMatchObject({ effects: 1, processed: 1, dlq: 0, states: ['completed'] });
      const { rows } = await admin.query(
        `select retry_count from pgboss.job where name = $1 and data->>'eventId' = $2`,
        [ECHO, eventId],
      );
      expect(rows).toEqual([{ retry_count: 1 }]); // dikedarkan ulang oleh supervise, bukan dikirim ulang
      expect(probe.attempts).toBe(1);

      // Handler proses lama yang ternyata masih hidup: berhenti di processed_event, tanpa efek kedua.
      expect(await runOutboxJob(h.tenantDb, handler, data)).toBe('duplicate');
      expect(await counts(admin, eventId)).toMatchObject({ effects: 1, processed: 1 });
      expect(probe.attempts).toBe(1);
    } finally {
      await stopFastForward();
      await relay.stop();
      await host.onApplicationShutdown();
    }
  });
});
