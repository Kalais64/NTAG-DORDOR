import { EVENT_REGISTRY } from '@seduhin/contracts';
import type { EventKey, EventPayload } from '@seduhin/contracts';

import type { Tx } from '../tenancy/with-tenant.js';

/**
 * Galat tanpa retry (event tak terbaca lewat RLS, payload tak sah, atau dari handler): job langsung ke
 * `<handler>.dlq` setelah 1 percobaan. Handler boleh melempar atau mengembalikannya; transaksi tetap di-rollback.
 */
export class PermanentError extends Error {
  override readonly name = 'PermanentError';
}

export class OutboxHandlerConfigError extends Error {
  override readonly name = 'OutboxHandlerConfigError';
}

/** Event untuk handler: payload sudah di-decode ke bentuk domain skema registry. */
export interface OutboxEvent<P = unknown> {
  readonly id: string;
  readonly tenantId: string;
  readonly outletId: string | null;
  readonly type: string;
  readonly version: number;
  readonly occurredAt: Date;
  readonly payload: P;
}

export interface OutboxHandlerMeta<K extends EventKey = EventKey> {
  /** `Type@version` di `EVENT_REGISTRY` (tipe: kunci terdaftar saja). */
  readonly event: K;
  /** `<modul>.<aksi>`, mis. `core-pos.outlet-defaults` = nama queue pg-boss (+ `.dlq`). */
  readonly name: string;
  /** PLATFORM-007 hanya modul inti (selalu aktif); modul opsional + cek `outlet_module` di PLATFORM-009. */
  readonly module: `CORE_${string}`;
}

export type OutboxHandlerFn = (tx: Tx, event: OutboxEvent) => Promise<unknown>;

/** Signature method `@OutboxHandler({ event: K })`: payload = bentuk domain skema registry event `K`. */
export type OutboxHandlerMethod<K extends EventKey> = (
  tx: Tx,
  event: OutboxEvent<EventPayload<K>>,
) => Promise<unknown>;

export interface BoundOutboxHandler {
  readonly meta: OutboxHandlerMeta;
  readonly handle: OutboxHandlerFn;
}

const meta = new WeakMap<object, Map<string | symbol, OutboxHandlerMeta>>();
const NAME = /^core-[a-z]+\.[a-z0-9][a-z0-9-]{0,40}$/;

/**
 * Tandai method `handle(tx, event)` sebagai handler outbox; queue + DLQ dibuat saat startup. Tipe ketat:
 * `event` harus kunci registry dan signature method harus menerima payload event itu (salah = galat typecheck).
 */
export function OutboxHandler<const K extends EventKey>(m: OutboxHandlerMeta<K>) {
  return <F extends OutboxHandlerMethod<K>>(
    target: object,
    method: string | symbol,
    descriptor: TypedPropertyDescriptor<F>,
  ): void => {
    if (typeof descriptor.value !== 'function')
      throw new OutboxHandlerConfigError(`${m.name}: @OutboxHandler hanya untuk method`);
    let byName = meta.get(target);
    if (!byName) meta.set(target, (byName = new Map<string | symbol, OutboxHandlerMeta>()));
    byName.set(method, m);
  };
}

/** Metadata `@OutboxHandler` method `method` pada prototype `target`. */
export function outboxHandlerMetaOf(
  target: object,
  method: string | symbol,
): OutboxHandlerMeta | undefined {
  return meta.get(target)?.get(method);
}

/** Pagar startup: nama unik + sah, modul inti, prefiks nama = modul, event terdaftar. */
export function assertHandlers(handlers: readonly BoundOutboxHandler[]): void {
  const seen = new Set<string>();
  for (const { meta: m } of handlers) {
    const slug = m.module.toLowerCase().replaceAll('_', '-');
    if (!/^CORE_[A-Z]+$/.test(m.module))
      throw new OutboxHandlerConfigError(`${m.name}: hanya handler modul inti (PLATFORM-009)`);
    if (!NAME.test(m.name) || !m.name.startsWith(`${slug}.`))
      throw new OutboxHandlerConfigError(`${m.name}: nama handler harus '${slug}.<aksi>'`);
    if (!EVENT_REGISTRY.has(m.event))
      throw new OutboxHandlerConfigError(`${m.name}: event ${m.event} tidak terdaftar`);
    if (seen.has(m.name)) throw new OutboxHandlerConfigError(`nama handler ganda: ${m.name}`);
    seen.add(m.name);
  }
}
