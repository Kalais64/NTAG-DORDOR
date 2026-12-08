// PLATFORM-007 AC3 (worker.tenant-isolation): job palsu `tenantId = B` untuk event milik A → event tidak terbaca di
// withTenant(B), handler tidak jalan, langsung DLQ setelah 1 percobaan, 0 baris di A/B. Job sah menulis ber-tenant A.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { OutboxWorkerHost } from '../src/platform/jobs/index.js';
import { OutboxHandlerRegistry } from '../src/platform/outbox/index.js';
import { A, B, startHarness } from './support.js';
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

const probe: Probe = { attempts: 0, steps: ['ok'] };
let h: Harness;
let admin: pg.Client;
let host: OutboxWorkerHost;
let relay: Awaited<ReturnType<typeof startRelay>>;

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
  ({ host } = await startWorker(h, [echo(probe)]));
  relay = await startRelay(h, new OutboxHandlerRegistry());
});
afterAll(async () => {
  await relay.stop();
  await host.onApplicationShutdown();
  await h.stop();
});

const rowsOf = async (table: string, tenant: string) =>
  (
    await admin.query<{ n: number }>(
      `select count(*)::int as n from ${table} where tenant_id = $1`,
      [tenant],
    )
  ).rows[0]?.n;

describe('AC3 isolasi tenant worker (worker.tenant-isolation)', () => {
  it('job dipalsukan tenantId B untuk event A → tanpa handler, DLQ 1 percobaan, 0 baris tertulis', async () => {
    const before = {
      auditA: await rowsOf('platform.audit_log', A.tenant),
      auditB: await rowsOf('platform.audit_log', B.tenant),
      processedB: await rowsOf('platform.processed_event', B.tenant),
    };
    const eventId = await addShiftOpened(h, A);
    await relay.boss.send(ECHO, { eventId, tenantId: B.tenant });
    const c = await waitFor(
      () => counts(admin, eventId),
      (x) => x.dlq === 1,
    );
    expect(c).toMatchObject({ effects: 0, processed: 0, dlq: 1, states: ['failed'] });
    const { rows } = await admin.query(
      `select retry_count from pgboss.job where name = $1 and data->>'eventId' = $2`,
      [ECHO, eventId],
    );
    expect(rows).toEqual([{ retry_count: 0 }]); // galat permanen, bukan 6 percobaan
    expect(probe.attempts).toBe(0);
    expect({
      auditA: await rowsOf('platform.audit_log', A.tenant),
      auditB: await rowsOf('platform.audit_log', B.tenant),
      processedB: await rowsOf('platform.processed_event', B.tenant),
    }).toEqual(before);
  });

  it('job sah: tulisan handler + processed_event ber-tenant_id event (A)', async () => {
    const eventId = await addShiftOpened(h, A);
    await relay.boss.send(ECHO, { eventId, tenantId: A.tenant });
    const c = await waitFor(
      () => counts(admin, eventId),
      (x) => x.states?.[0] === 'completed',
    );
    expect(c).toMatchObject({ effects: 1, processed: 1, effect_tenants: [A.tenant] });
    const { rows } = await admin.query(
      `select tenant_id from platform.processed_event where event_id = $1`,
      [eventId],
    );
    expect(rows).toEqual([{ tenant_id: A.tenant }]);
    expect(probe.attempts).toBe(1);
  });
});
