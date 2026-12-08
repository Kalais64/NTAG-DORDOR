import { EVENT_REGISTRY, eventKey } from '@seduhin/contracts';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { uuidv7 } from '../db/uuidv7.js';
import { markWakeAfterCommit, tenantContextOf } from '../tenancy/with-tenant.js';
import type { Tx } from '../tenancy/with-tenant.js';
import { outboxEvent } from './schema.js';

/** Event tak terdaftar / payload tak sah / outlet bertentangan: galat sebelum commit, transaksi bisnis gagal. */
export class OutboxEventError extends Error {
  override readonly name = 'OutboxEventError';
}

/** `payload` = bentuk domain (`z.output` skema registry, mis. Rupiah `bigint`); disimpan dalam bentuk wire. */
export interface OutboxEventInput {
  readonly type: string;
  readonly version: number;
  readonly payload: unknown;
}

export interface OutboxAddOptions {
  /** Hanya untuk konteks tanpa outlet (CLI `forOperator`, job). Konteks ber-outlet: harus sama atau kosong. */
  readonly outletId?: string;
}

/**
 * Satu pintu tulis outbox (ADR-001 §4, PLATFORM-006): validasi terhadap `EVENT_REGISTRY`, `tenant_id`/`outlet_id`
 * dari `TenantContext` tx (tidak pernah dari payload), lalu relay dibangunkan setelah commit.
 */
async function add(
  tx: Tx,
  event: OutboxEventInput,
  opts: OutboxAddOptions = {},
): Promise<{ eventId: string }> {
  const ctx = tenantContextOf(tx);
  const key = eventKey(event.type, event.version);
  const def = EVENT_REGISTRY.get(key);
  if (!def) throw new OutboxEventError(`event ${key} tidak terdaftar`);
  if (ctx.outletId !== undefined && opts.outletId !== undefined && opts.outletId !== ctx.outletId) {
    throw new OutboxEventError('outletId bertentangan dengan konteks');
  }
  let payload: unknown;
  try {
    payload = z.encode(def.schema, event.payload);
  } catch (err) {
    throw new OutboxEventError(`payload ${key} tidak sah`, { cause: err });
  }
  const eventId = uuidv7();
  await tx.insert(outboxEvent).values({
    id: eventId,
    tenantId: ctx.tenantId,
    outletId: opts.outletId ?? ctx.outletId ?? null,
    type: def.type,
    version: def.version,
    payload,
  });
  markWakeAfterCommit(tx);
  return { eventId };
}

/** Baris outbox apa adanya (payload bentuk wire). */
export type StoredOutboxEvent = typeof outboxEvent.$inferSelect;

/** Baca ulang event di `tx` (worker, PLATFORM-007). `undefined` = tidak ada atau milik tenant lain (RLS). */
async function read(tx: Tx, eventId: string): Promise<StoredOutboxEvent | undefined> {
  const [row] = await tx.select().from(outboxEvent).where(eq(outboxEvent.id, eventId));
  return row;
}

export const outbox = { add, read } as const;
