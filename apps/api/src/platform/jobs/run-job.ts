import { EVENT_REGISTRY, eventKey, isCoreModule } from '@seduhin/contracts';
import type { ModuleCode } from '@seduhin/contracts';
import { z } from 'zod';

import { systemClock } from '../clock/clock.js';
import { ModuleStatus } from '../modules/module-status.js';
import { outbox } from '../outbox/index.js';
import type { TenantDb, Tx } from '../tenancy/with-tenant.js';
import { forJob } from './for-job.js';
import { PermanentError } from './outbox-handler.js';
import type { BoundOutboxHandler } from './outbox-handler.js';
import { processedEvent } from './schema.js';

/** Data job dari relay (ADR-001 §8): hanya id, tanpa payload. */
const JobDataSchema = z.strictObject({ eventId: z.uuid(), tenantId: z.uuid() });

/**
 * `duplicate` = `processed_event` sudah ada: selesai tanpa efek. `skipped_module_inactive` = handler modul opsional,
 * modul nonaktif di outlet event (atau event tanpa outlet): penanda ditulis, handler tidak jalan (PLATFORM-009).
 */
export type JobRun = 'done' | 'duplicate' | 'skipped_module_inactive';

/** Facade `ModuleStatus.isEnabled` (dibaca di tx handler, RLS tenant job). */
export interface ModuleGate {
  isEnabled(tx: Tx, outletId: string, code: ModuleCode): Promise<boolean>;
}
const DEFAULT_GATE: ModuleGate = new ModuleStatus(systemClock);

/** Modul inti selalu aktif; opsional hanya bila aktif di outlet event (tanpa outlet = tidak aktif, aman). */
const moduleActive = async (tx: Tx, gate: ModuleGate, code: ModuleCode, outletId: string | null) =>
  isCoreModule(code) || (outletId !== null && (await gate.isEnabled(tx, outletId, code)));

/**
 * Pembungkus handler idempoten (PLATFORM-007): `withTenant(forJob)` → baca ulang event lewat RLS → INSERT
 * `processed_event` (konflik = sudah diproses) → handler di transaksi yang SAMA. Galat biasa = rollback
 * (termasuk `processed_event`) dan pg-boss mengulang; `PermanentError` = rollback lalu langsung DLQ.
 * Modul opsional nonaktif di outlet event → `processed_event.outcome = skipped_module_inactive` tanpa handler; karena
 * penanda sudah ada, mengaktifkan modul lalu mengirim ulang job tidak memproses ulang (BR-01-4).
 */
export async function runOutboxJob(
  db: TenantDb,
  h: BoundOutboxHandler,
  data: unknown,
  modules: ModuleGate = DEFAULT_GATE,
): Promise<JobRun> {
  const job = JobDataSchema.safeParse(data);
  if (!job.success) throw new PermanentError('data job tidak sah');
  const { eventId, tenantId } = job.data;
  return db.withTenant(forJob(tenantId, h.meta.name), async (tx) => {
    const stored = await outbox.read(tx, eventId);
    if (!stored) throw new PermanentError('event tidak terbaca lewat RLS tenant job');
    const key = eventKey(stored.type, stored.version);
    const def = EVENT_REGISTRY.get(key);
    if (key !== h.meta.event || !def)
      throw new PermanentError(`event ${key} bukan ${h.meta.event}`);
    let payload: unknown;
    try {
      payload = z.decode(def.schema, stored.payload);
    } catch {
      throw new PermanentError(`payload ${key} gagal validasi skema registry`);
    }
    const active = await moduleActive(tx, modules, h.meta.module, stored.outletId);
    const outcome = active ? 'done' : 'skipped_module_inactive';
    const fresh = await tx
      .insert(processedEvent)
      .values({ tenantId: stored.tenantId, eventId, handler: h.meta.name, outcome })
      .onConflictDoNothing({ target: [processedEvent.eventId, processedEvent.handler] })
      .returning({ id: processedEvent.id });
    if (fresh.length === 0) return 'duplicate';
    if (!active) return outcome;
    const { id, tenantId: tenant, outletId, type, version, occurredAt } = stored;
    const event = { id, tenantId: tenant, outletId, type, version, occurredAt, payload };
    const out = await h.handle(tx, event);
    if (out instanceof PermanentError) throw out; // rollback efek + processed_event
    return 'done';
  });
}
