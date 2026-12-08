import {
  EDGES,
  EVENT_REGISTRY,
  MODULES,
  ModuleCodeSchema,
  validateMatrix,
} from '@seduhin/contracts';
import type {
  CatalogEntry,
  EventKey,
  EventPayload,
  ModuleCode,
  ModuleEdge,
} from '@seduhin/contracts';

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
  /**
   * Modul pemilik (PLATFORM-009): harus pendengar `event` di katalog (`listeners`). Modul opsional dilewati untuk
   * outlet yang modulnya nonaktif (`processed_event.outcome = skipped_module_inactive`).
   */
  readonly module: ModuleCode;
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
const NAME = /^(?:core|mod)-[a-z]+(?:-[a-z]+)*\.[a-z0-9][a-z0-9-]{0,40}$/;

/** Katalog event yang diperiksa saat startup; produksi = `EVENT_REGISTRY` (test boleh memberi fixture). */
export type EventCatalog = ReadonlyMap<string, CatalogEntry>;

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

/**
 * Pagar startup (PLATFORM-007/009): matrix + katalog sah (`validateMatrix`), modul terdaftar dan tersedia, nama unik
 * ber-prefiks modul, event terdaftar, dan pasangan (event, modul) ada di `listeners` (tepi pendengar → pemancar
 * dijamin `validateMatrix`). Melanggar = app gagal start.
 */
export function assertHandlers(
  handlers: readonly BoundOutboxHandler[],
  catalog: EventCatalog = EVENT_REGISTRY,
  edges: readonly ModuleEdge[] = EDGES,
): void {
  const fail = (msg: string) => new OutboxHandlerConfigError(msg);
  const matrix = validateMatrix(MODULES, edges, catalog.values());
  if (matrix.length) throw fail(`matrix modul/katalog event tidak sah: ${matrix.join('; ')}`);
  const seen = new Set<string>();
  for (const { meta: m } of handlers) {
    const code = ModuleCodeSchema.safeParse(m.module);
    if (!code.success) throw fail(`${m.name}: modul ${m.module} tidak terdaftar di MODULES`);
    if (!MODULES[code.data].available)
      throw fail(`${m.name}: modul ${code.data} belum tersedia (available: false)`);
    const slug = code.data.toLowerCase().replaceAll('_', '-');
    if (!NAME.test(m.name) || !m.name.startsWith(`${slug}.`))
      throw fail(`${m.name}: nama handler harus '${slug}.<aksi>'`);
    const ev = catalog.get(m.event);
    if (!ev) throw fail(`${m.name}: event ${m.event} tidak terdaftar`);
    if (!ev.listeners.includes(code.data))
      throw fail(`${m.name}: ${code.data} bukan pendengar ${m.event} (EVENT_REGISTRY listeners)`);
    if (seen.has(m.name)) throw fail(`nama handler ganda: ${m.name}`);
    seen.add(m.name);
  }
}
