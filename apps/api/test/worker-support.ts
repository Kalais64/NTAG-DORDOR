// Harness worker event PLATFORM-007: handler uji `core-pos.test-echo` (ShiftOpened@1) yang efeknya satu baris
// audit_log ber-tenant_id event, relay `sys_relay` asli, dan worker `OutboxWorkerHost` asli (app + sys_boss)
// dengan interval kecil. Tanpa sleep tetap: semua tunggu memakai `waitFor` berbatas waktu.
import { EVENT_REGISTRY, SHIFT_OPENED } from '@seduhin/contracts';
import type { ModuleCode, ShiftOpenedV1 } from '@seduhin/contracts';
import type pg from 'pg';
import { PgBoss } from 'pg-boss';

import { PGBOSS_SCHEMA } from '../src/platform/db/migrate.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { OutboxWorkerHost, PermanentError } from '../src/platform/jobs/index.js';
import type { EventCatalog, WorkerTuning } from '../src/platform/jobs/index.js';
import type { BoundOutboxHandler } from '../src/platform/jobs/outbox-handler.js';
import { OutboxHandlerRegistry, outbox } from '../src/platform/outbox/index.js';
import { OutboxRelay } from '../src/platform/outbox/relay.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { TenantIds } from './support.js';
import { insertRow, testPool } from './support.js';
import type { Harness } from './support.js';

export const ECHO = 'core-pos.test-echo';

/** `EVENT_REGISTRY` + pendengar tambahan (fixture): pagar startup PLATFORM-009 menolak pasangan di luar `listeners`. */
export function catalogWith(extra: Record<string, ModuleCode[]>): EventCatalog {
  return new Map(
    [...EVENT_REGISTRY].map(([k, d]) => [
      k,
      { ...d, listeners: [...d.listeners, ...(extra[k] ?? [])] },
    ]),
  );
}
/** Pendengar uji: `CORE_POS` ⇢ ShiftOpened (tepi core CORE_POS → CORE_SHIFT), `MOD_KDS` ⇢ OrderPaid (requires CORE_POS). */
export const TEST_CATALOG = catalogWith({
  'ShiftOpened@1': ['CORE_POS'],
  'OrderPaid@1': ['MOD_KDS'],
});
export const FAST: WorkerTuning = {
  pollingIntervalSeconds: 0.5,
  superviseIntervalSeconds: 1,
  monitorIntervalSeconds: 1,
};
const quiet = { warn: () => undefined, error: () => undefined };

/** Perilaku handler uji per percobaan: `ok`, `slow` (ok setelah 300 ms), `throw` (galat biasa), `permanent`. */
export type Step = 'ok' | 'slow' | 'throw' | 'permanent';
export interface Probe {
  attempts: number;
  /** Langkah per percobaan; setelah habis memakai langkah terakhir. */
  steps: Step[];
}

/** Handler uji: efek = baris audit_log (tenant_id dari event) di tx pembungkus, lalu perilaku `steps`. */
export function echo(probe: Probe, name = ECHO): BoundOutboxHandler {
  return {
    meta: { event: 'ShiftOpened@1', name, module: 'CORE_POS' },
    handle: async (tx, event) => {
      const step = probe.steps[Math.min(probe.attempts, probe.steps.length - 1)] ?? 'ok';
      probe.attempts++;
      await insertRow(tx, 'platform.audit_log', {
        id: uuidv7(),
        tenant_id: event.tenantId,
        action: 'test.echo',
        entity_type: name,
        entity_id: event.id,
      });
      if (step === 'throw') throw new Error('galat sementara');
      if (step === 'permanent') return new PermanentError('ditolak handler');
      if (step === 'slow') await new Promise((r) => setTimeout(r, 300));
      return undefined;
    },
  };
}

export async function startWorker(
  h: Harness,
  handlers: BoundOutboxHandler[],
  tuning: WorkerTuning = FAST,
): Promise<{ host: OutboxWorkerHost; registry: OutboxHandlerRegistry }> {
  const registry = new OutboxHandlerRegistry();
  const host = new OutboxWorkerHost(
    h.tenantDb,
    registry,
    { app: h.db.url('app'), boss: h.db.url('sys_boss') },
    () => handlers,
    tuning,
    { catalog: TEST_CATALOG },
  );
  await host.onModuleInit();
  await host.onApplicationBootstrap();
  return { host, registry };
}

/** Relay `sys_relay` asli (seq + send dalam satu transaksi). `stop()` menutup pool + boss. */
export async function startRelay(h: Harness, registry: OutboxHandlerRegistry) {
  const pool = testPool(h.db.url('sys_relay'), 2);
  const boss = new PgBoss({
    connectionString: h.db.url('sys_relay'),
    schema: PGBOSS_SCHEMA,
    max: 1,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
    persistQueueStats: false,
  });
  await boss.start();
  const relay = new OutboxRelay(pool, boss, registry, { logger: quiet });
  return {
    boss,
    publish: () => relay.runOnce(),
    async stop() {
      await boss.stop({ graceful: false });
      await pool.end();
    },
  };
}

/** Event ShiftOpened@1 tenant `t` lewat satu pintu `outbox.add`. */
export async function addShiftOpened(h: Harness, t: TenantIds): Promise<string> {
  const payload: ShiftOpenedV1 = {
    shiftId: uuidv7(),
    outletId: t.outlet,
    deviceId: uuidv7(),
    businessDayId: t.businessDay,
    businessDate: '2026-12-08',
    openingFloat: 0n,
    openedBy: t.user,
    openedAt: new Date().toISOString(),
  };
  return h.tenantDb.withTenant(forSeed(t.tenant, { outletId: t.outlet }), async (tx) => {
    const { eventId } = await outbox.add(tx, { ...SHIFT_OPENED, payload });
    return eventId;
  });
}

export async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000) {
  const until = Date.now() + ms;
  let v = await read();
  while (!ok(v) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 50));
    v = await read();
  }
  return v;
}

/** Hitungan per event (dibaca superuser): efek handler, processed_event, job DLQ, state job di queue handler. */
export async function counts(admin: pg.Client, eventId: string, handler = ECHO) {
  const { rows } = await admin.query<{
    effects: number;
    effect_tenants: string[] | null;
    processed: number;
    dlq: number;
    states: string[] | null;
  }>(
    `select (select count(*)::int from platform.audit_log where entity_id = $1::text and entity_type = $2) as effects,
            (select array_agg(distinct tenant_id::text) from platform.audit_log
              where entity_id = $1::text and entity_type = $2) as effect_tenants,
            (select count(*)::int from platform.processed_event where event_id = $1::uuid and handler = $2) as processed,
            (select count(*)::int from ${PGBOSS_SCHEMA}.job where name = $2 || '.dlq' and data->>'eventId' = $1::text) as dlq,
            (select array_agg(state::text order by created_on) from ${PGBOSS_SCHEMA}.job
              where name = $2 and data->>'eventId' = $1::text) as states`,
    [eventId, handler],
  );
  const r = rows[0];
  if (!r) throw new Error('counts kosong');
  return r;
}

/**
 * Backoff retry asli (retryLimit 5, retryBackoff) dipertahankan; test memajukan `start_after` job `retry`
 * agar tidak menunggu jeda eksponensial. Kembalian = penghenti.
 */
export function fastForwardRetries(admin: pg.Client): () => Promise<void> {
  const state = { on: true };
  const loop = (async () => {
    while (state.on) {
      await admin.query(
        `update ${PGBOSS_SCHEMA}.job set start_after = now() where state = 'retry' and start_after > now()`,
      );
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  return async () => {
    state.on = false;
    await loop;
  };
}
