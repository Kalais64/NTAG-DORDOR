// PLATFORM-007 AC2 (worker.permanent-error): `PermanentError` dari handler, payload gagal validasi skema registry,
// atau data job tak sah → 1 percobaan, langsung `<handler>.dlq`, tanpa efek dan tanpa processed_event.
import { Logger } from '@nestjs/common';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { DLQ_RETENTION_SECONDS } from '../src/platform/jobs/index.js';
import type { OutboxWorkerHost } from '../src/platform/jobs/index.js';
import { OutboxHandlerRegistry } from '../src/platform/outbox/index.js';
import { A, startHarness } from './support.js';
import type { Harness } from './support.js';
import {
  addShiftOpened,
  counts,
  echo,
  startRelay,
  startWorker,
  waitFor,
} from './worker-support.js';
import type { Probe } from './worker-support.js';

const REJECT = 'core-pos.test-reject';
const STRICT = 'core-pos.test-strict';
const reject: Probe = { attempts: 0, steps: ['permanent'] };
const strict: Probe = { attempts: 0, steps: ['ok'] };
let h: Harness;
let admin: pg.Client;
let host: OutboxWorkerHost;
let relay: Awaited<ReturnType<typeof startRelay>>;
const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
  ({ host } = await startWorker(h, [echo(reject, REJECT), echo(strict, STRICT)]));
  relay = await startRelay(h, new OutboxHandlerRegistry());
});
afterAll(async () => {
  await relay.stop();
  await host.onApplicationShutdown();
  await h.stop();
  log.mockRestore();
});

const retryCount = async (name: string, eventId: string) =>
  (
    await admin.query<{ retry_count: number; state: string }>(
      `select retry_count, state from pgboss.job where name = $1 and data->>'eventId' = $2`,
      [name, eventId],
    )
  ).rows;

describe('AC2 galat permanen (worker.permanent-error)', () => {
  it('handler mengembalikan PermanentError → dijalankan 1×, job di DLQ, efek di-rollback', async () => {
    const eventId = await addShiftOpened(h, A);
    await relay.boss.send(REJECT, { eventId, tenantId: A.tenant });
    const c = await waitFor(
      () => counts(admin, eventId, REJECT),
      (x) => x.dlq === 1,
    );
    expect(c).toMatchObject({ effects: 0, processed: 0, dlq: 1, states: ['failed'] });
    expect(reject.attempts).toBe(1);
    expect(await retryCount(REJECT, eventId)).toEqual([{ retry_count: 0, state: 'failed' }]);
    const line = log.mock.calls.map((a) => String(a[0])).find((m) => m.includes(eventId));
    expect(line).toMatch(/galat permanen/);
    expect(line).toContain(`handler=${REJECT}`);
    expect(line).toContain('ditolak handler');
  });

  it('payload event gagal validasi skema registry → handler tidak dipanggil, langsung DLQ', async () => {
    const eventId = uuidv7();
    await admin.query(
      `insert into platform.outbox_event (id, tenant_id, type, version, payload)
       values ($1, $2, 'ShiftOpened', 1, '{"shiftId":"bukan-uuid"}')`,
      [eventId, A.tenant],
    );
    await relay.boss.send(STRICT, { eventId, tenantId: A.tenant });
    const c = await waitFor(
      () => counts(admin, eventId, STRICT),
      (x) => x.dlq === 1,
    );
    expect(c).toMatchObject({ effects: 0, processed: 0, dlq: 1 });
    expect(await retryCount(STRICT, eventId)).toEqual([{ retry_count: 0, state: 'failed' }]);
    expect(strict.attempts).toBe(0);
  });

  it('data job tak sah (tanpa tenantId) → DLQ setelah 1 percobaan', async () => {
    const eventId = await addShiftOpened(h, A);
    await relay.boss.send(STRICT, { eventId });
    const c = await waitFor(
      () => counts(admin, eventId, STRICT),
      (x) => x.dlq === 1,
    );
    expect(c).toMatchObject({ effects: 0, processed: 0, dlq: 1 });
    expect(await retryCount(STRICT, eventId)).toEqual([{ retry_count: 0, state: 'failed' }]);
    expect(strict.attempts).toBe(0);
  });

  it('eventId job bukan UUID (job palsu) → DLQ 1 percobaan, log tanpa isi eventId mentah', async () => {
    const forged = 'x\nPALSU level=info';
    await relay.boss.send(STRICT, { eventId: forged, tenantId: A.tenant });
    const dlq = await waitFor(
      async () =>
        (
          await admin.query<{ n: number }>(
            `select count(*)::int as n from pgboss.job where name = $1 and data->>'eventId' = $2`,
            [`${STRICT}.dlq`, forged],
          )
        ).rows[0]?.n,
      (n) => n === 1,
    );
    expect(dlq).toBe(1);
    expect(await retryCount(STRICT, forged)).toEqual([{ retry_count: 0, state: 'failed' }]);
    const line = log.mock.calls
      .map((a) => String(a[0]))
      .find((m) => m.includes(`handler=${STRICT}`) && m.includes('eventId=?'));
    expect(line).toBeDefined();
    expect(log.mock.calls.map((a) => String(a[0])).filter((m) => m.includes('PALSU'))).toEqual([]);
    expect(strict.attempts).toBe(0);
  });

  it.each([
    ['nil', '00000000-0000-0000-0000-000000000000'],
    ['max', 'ffffffff-ffff-ffff-ffff-ffffffffffff'],
  ])(
    'tenantId job UUID %s (lolos z.uuid, ditolak konteks tenant) → DLQ 1 percobaan',
    async (_, tenantId) => {
      const eventId = await addShiftOpened(h, A);
      await relay.boss.send(STRICT, { eventId, tenantId });
      const c = await waitFor(
        () => counts(admin, eventId, STRICT),
        (x) => x.dlq === 1,
      );
      expect(c).toMatchObject({ effects: 0, processed: 0, dlq: 1 });
      expect(await retryCount(STRICT, eventId)).toEqual([{ retry_count: 0, state: 'failed' }]);
      expect(strict.attempts).toBe(0);
      const line = log.mock.calls.map((a) => String(a[0])).find((m) => m.includes(eventId));
      expect(line).toMatch(/galat permanen.*tenantId job/);
    },
  );

  it('job DLQ disimpan DLQ_RETENTION_SECONDS (bukan bawaan pg-boss 14 hari)', async () => {
    const eventId = await addShiftOpened(h, A);
    await relay.boss.send(REJECT, { eventId, tenantId: A.tenant });
    await waitFor(
      () => counts(admin, eventId, REJECT),
      (x) => x.dlq === 1,
    );
    const { rows } = await admin.query<{ queue: number; job: number }>(
      `select q.retention_seconds as queue,
              extract(epoch from j.keep_until - j.created_on)::int as job
         from pgboss.queue q join pgboss.job j on j.name = q.name
        where q.name = $1 and j.data->>'eventId' = $2`,
      [`${REJECT}.dlq`, eventId],
    );
    expect(DLQ_RETENTION_SECONDS).toBe(365 * 24 * 3600);
    expect(rows).toEqual([{ queue: DLQ_RETENTION_SECONDS, job: DLQ_RETENTION_SECONDS }]);
  });
});
