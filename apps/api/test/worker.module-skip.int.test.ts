// PLATFORM-009 AC4 (worker.module-skip): handler modul opsional `mod-kds.test` (OrderPaid@1) lewat relay + worker asli.
// KDS nonaktif di outlet event → handler tidak jalan, `processed_event.outcome = skipped_module_inactive`; KDS diaktifkan
// lalu job lama dikirim ulang → tetap tidak jalan (BR-01-4); event baru → jalan. Isolasi tenant: KDS aktif di B tidak
// membuat handler jalan untuk event A; efek event B ber-tenant B. Event tanpa outlet → dilewati (aman).
import { ORDER_PAID } from '@seduhin/contracts';
import type { OrderPaidV1 } from '@seduhin/contracts';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uuidv7 } from '../src/platform/db/uuidv7.js';
import type { OutboxWorkerHost } from '../src/platform/jobs/index.js';
import type { BoundOutboxHandler } from '../src/platform/jobs/outbox-handler.js';
import { runOutboxJob } from '../src/platform/jobs/run-job.js';
import { outletModule } from '../src/platform/modules/schema.js';
import { outbox } from '../src/platform/outbox/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { A, B, insertRow, startHarness } from './support.js';
import type { Harness, TenantIds } from './support.js';
import { counts, startRelay, startWorker, waitFor } from './worker-support.js';

const KDS = 'mod-kds.test';
let h: Harness;
let admin: pg.Client;
let host: OutboxWorkerHost;
let relay: Awaited<ReturnType<typeof startRelay>>;
let attempts = 0;

/** Handler uji modul opsional: efek = satu baris audit_log ber-tenant_id event. */
const kds: BoundOutboxHandler = {
  meta: { event: 'OrderPaid@1', name: KDS, module: 'MOD_KDS' },
  handle: async (tx, event) => {
    attempts++;
    await insertRow(tx, 'platform.audit_log', {
      id: uuidv7(),
      tenant_id: event.tenantId,
      action: 'test.kds',
      entity_type: KDS,
      entity_id: event.id,
    });
  },
};

async function setKds(t: TenantIds, enabled: boolean) {
  await h.tenantDb.withTenant(forSeed(t.tenant, { outletId: t.outlet }), (tx) =>
    tx
      .insert(outletModule)
      .values({ id: uuidv7(), tenantId: t.tenant, outletId: t.outlet, module: 'MOD_KDS', enabled })
      .onConflictDoUpdate({
        target: [outletModule.tenantId, outletModule.outletId, outletModule.module],
        set: { enabled },
      }),
  );
}

/** OrderPaid@1 tenant `t`; `withOutlet=false` → event tanpa `outlet_id`. */
async function addOrderPaid(t: TenantIds, withOutlet = true): Promise<string> {
  const payload: OrderPaidV1 = {
    orderId: uuidv7(),
    outletId: t.outlet,
    shiftId: uuidv7(),
    businessDate: '2026-12-08',
    grandTotal: 25_000n,
    taxTotal: 0n,
    serviceCharge: 0n,
    rounding: 0n,
    payments: [{ kind: 'cash', amount: 25_000n }],
  };
  const ctx = withOutlet ? forSeed(t.tenant, { outletId: t.outlet }) : forSeed(t.tenant);
  return h.tenantDb.withTenant(ctx, async (tx) => {
    const { eventId } = await outbox.add(tx, { ...ORDER_PAID, payload });
    return eventId;
  });
}

const outcome = async (eventId: string) =>
  (
    await admin.query<{ outcome: string; tenant_id: string }>(
      `select outcome::text, tenant_id::text from platform.processed_event where event_id = $1 and handler = $2`,
      [eventId, KDS],
    )
  ).rows;
const completed = (eventId: string, n = 1) =>
  waitFor(
    () => counts(admin, eventId, KDS),
    (c) => c.states?.length === n && c.states.every((s) => s === 'completed'),
  );

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
  const w = await startWorker(h, [kds]);
  host = w.host;
  relay = await startRelay(h, w.registry);
});
afterAll(async () => {
  await relay.stop();
  await host.onApplicationShutdown();
  await h.stop();
});

describe('AC4 handler modul opsional dilewati bila modul nonaktif (worker.module-skip)', () => {
  it('KDS nonaktif → skipped_module_inactive tanpa efek; diaktifkan + job lama dikirim ulang → tetap tidak jalan', async () => {
    await setKds(A, false);
    const before = attempts;
    const eventId = await addOrderPaid(A);
    await relay.publish();
    expect((await completed(eventId)).states).toEqual(['completed']);
    expect(await outcome(eventId)).toEqual([
      { outcome: 'skipped_module_inactive', tenant_id: A.tenant },
    ]);
    expect(await counts(admin, eventId, KDS)).toMatchObject({ effects: 0, processed: 1, dlq: 0 });

    await setKds(A, true);
    await relay.boss.send(KDS, { eventId, tenantId: A.tenant });
    expect((await completed(eventId, 2)).states).toEqual(['completed', 'completed']);
    expect(await outcome(eventId)).toEqual([
      { outcome: 'skipped_module_inactive', tenant_id: A.tenant },
    ]);
    expect(await counts(admin, eventId, KDS)).toMatchObject({ effects: 0, processed: 1 });
    expect(attempts).toBe(before);

    const fresh = await addOrderPaid(A); // event baru setelah aktif → jalan
    await relay.publish();
    await completed(fresh);
    expect(await outcome(fresh)).toEqual([{ outcome: 'done', tenant_id: A.tenant }]);
    expect(await counts(admin, fresh, KDS)).toMatchObject({ effects: 1, processed: 1 });
    expect(attempts).toBe(before + 1);
  });

  it('isolasi tenant: KDS aktif di B·SNP, nonaktif di A·SNP → event A dilewati, event B jalan ber-tenant B', async () => {
    await setKds(A, false);
    await setKds(B, true);
    const [eventA, eventB] = [await addOrderPaid(A), await addOrderPaid(B)];
    await relay.publish();
    await completed(eventA);
    await completed(eventB);
    expect(await outcome(eventA)).toEqual([
      { outcome: 'skipped_module_inactive', tenant_id: A.tenant },
    ]);
    expect(await outcome(eventB)).toEqual([{ outcome: 'done', tenant_id: B.tenant }]);
    expect(await counts(admin, eventA, KDS)).toMatchObject({ effects: 0 });
    expect(await counts(admin, eventB, KDS)).toMatchObject({
      effects: 1,
      effect_tenants: [B.tenant],
    });
  });

  it('event tanpa outlet_id → modul opsional dianggap nonaktif (dilewati), modul inti tidak terpengaruh', async () => {
    await setKds(A, true);
    const eventId = await addOrderPaid(A, false);
    const data = { eventId, tenantId: A.tenant };
    const before = attempts;
    expect(await runOutboxJob(h.tenantDb, kds, data)).toBe('skipped_module_inactive');
    expect(await runOutboxJob(h.tenantDb, kds, data)).toBe('duplicate');
    expect(attempts).toBe(before);
    const core = { ...kds, meta: { ...kds.meta, name: 'core-pos.test-paid', module: 'CORE_POS' } };
    expect(await runOutboxJob(h.tenantDb, core as BoundOutboxHandler, data)).toBe('done');
    expect(attempts).toBe(before + 1);
  });
});
