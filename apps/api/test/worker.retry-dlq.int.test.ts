// PLATFORM-007 AC2 (worker.retry-dlq): galat 2× lalu sukses → 3 percobaan, efek 1×, processed_event dari percobaan
// sukses saja; galat terus → 5 retry lalu `<handler>.dlq` tanpa efek/processed_event. Kebijakan queue asli
// (retryLimit 5 + backoff) dipakai; test hanya memajukan `start_after` job retry.
import { Logger } from '@nestjs/common';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { OutboxWorkerHost } from '../src/platform/jobs/index.js';
import { OutboxHandlerRegistry } from '../src/platform/outbox/index.js';
import { A, startHarness } from './support.js';
import type { Harness } from './support.js';
import {
  addShiftOpened,
  counts,
  echo,
  fastForwardRetries,
  startRelay,
  startWorker,
  waitFor,
} from './worker-support.js';
import type { Probe } from './worker-support.js';

const RECOVER = 'core-pos.test-recover';
const BROKEN = 'core-pos.test-broken';
const recover: Probe = { attempts: 0, steps: ['throw', 'throw', 'ok'] };
const broken: Probe = { attempts: 0, steps: ['throw'] };
let h: Harness;
let admin: pg.Client;
let host: OutboxWorkerHost;
let relay: Awaited<ReturnType<typeof startRelay>>;
let stopFastForward: () => Promise<void>;

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
  ({ host } = await startWorker(h, [echo(recover, RECOVER), echo(broken, BROKEN)]));
  relay = await startRelay(h, new OutboxHandlerRegistry()); // dipakai sebagai pengirim job saja
  stopFastForward = fastForwardRetries(await h.db.connect('admin'));
});
afterAll(async () => {
  await stopFastForward();
  await relay.stop();
  await host.onApplicationShutdown();
  await h.stop();
});

describe('AC2 retry & dead letter (worker.retry-dlq)', () => {
  it('queue handler: retryLimit 5, backoff, dead letter <handler>.dlq, tanpa partisi', async () => {
    const { rows } = await admin.query(
      `select name, retry_limit, retry_backoff, dead_letter, partition from pgboss.queue
        where name like 'core-pos.test-%' order by name`,
    );
    const handlerQueue = (name: string) => ({
      name,
      retry_limit: 5,
      retry_backoff: true,
      dead_letter: `${name}.dlq`,
      partition: false,
    });
    const dlq = (name: string): unknown =>
      expect.objectContaining({ name, dead_letter: null, partition: false });
    expect(rows).toEqual([
      handlerQueue(BROKEN),
      dlq(`${BROKEN}.dlq`),
      handlerQueue(RECOVER),
      dlq(`${RECOVER}.dlq`),
    ]);
  });

  it('galat 2× lalu berhasil → dijalankan 3×, efek 1×, processed_event 1', async () => {
    const eventId = await addShiftOpened(h, A);
    await relay.boss.send(RECOVER, { eventId, tenantId: A.tenant });
    const c = await waitFor(
      () => counts(admin, eventId, RECOVER),
      (x) => x.states?.[0] === 'completed',
    );
    expect(c).toMatchObject({ effects: 1, processed: 1, dlq: 0, states: ['completed'] });
    expect(recover.attempts).toBe(3);
  });

  it('galat terus → 1 + 5 retry, lalu job di <handler>.dlq; tanpa efek & processed_event; log tanpa payload', async () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const eventId = await addShiftOpened(h, A);
    await relay.boss.send(BROKEN, { eventId, tenantId: A.tenant });
    const c = await waitFor(
      () => counts(admin, eventId, BROKEN),
      (x) => x.dlq === 1,
      30_000,
    );
    expect(c).toMatchObject({ effects: 0, processed: 0, dlq: 1, states: ['failed'] });
    expect(broken.attempts).toBe(6);
    const { rows } = await admin.query(
      `select retry_count from pgboss.job where name = $1 and data->>'eventId' = $2`,
      [BROKEN, eventId],
    );
    expect(rows).toEqual([{ retry_count: 5 }]);
    const lines = log.mock.calls.map((a) => String(a[0])).filter((m) => m.includes(eventId));
    expect(lines).toEqual([expect.stringMatching(new RegExp(`${BROKEN}\\.dlq setelah 5 retry`))]);
    expect(lines[0]).toContain(`handler=${BROKEN}`);
    expect(lines[0]).not.toMatch(/openingFloat|shiftId/);
    log.mockRestore();
  });
});
