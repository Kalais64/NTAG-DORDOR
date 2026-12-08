import { z } from 'zod';

import { OUTLET_CREATED, OutletCreatedV1Schema } from '../iam/outlet.js';
import { TENANT_PROVISIONED, TenantProvisionedV1Schema } from '../platform/index.js';
import {
  ORDER_PAID,
  ORDER_SUBMITTED,
  OrderPaidV1Schema,
  OrderSubmittedV1Schema,
} from '../pos/events.js';
import { SHIFT_OPENED, ShiftOpenedV1Schema } from '../shift/index.js';
import { SseRefSchema } from './stream.js';
import type { SseRef } from './stream.js';

/** Pemancar event: lapisan platform atau satu modul ERP (nama folder `apps/api/src/modules/<x>`). */
export type EventEmitterModule = 'platform' | `core-${string}` | `mod-${string}`;

export interface EventDefinition {
  readonly type: string;
  readonly version: number;
  /** Payload jsonb = bentuk wire (`z.input`); kode memegang bentuk domain (`z.output`), outbox meng-`encode`. */
  readonly schema: z.ZodType;
  readonly emitter: EventEmitterModule;
  /** Proyeksi stream SSE (PLATFORM-008): payload wire → `ref` (ID saja). Tanpa proyeksi = tidak dikirim ke stream. */
  readonly sse?: SseProjection;
}

/** Payload wire (jsonb) → `ref`; payload tanpa ID yang sah → galat (event dilewati server, dicatat). */
export type SseProjection = (payload: unknown) => SseRef;

/** Proyeksi yang mengambil kunci UUID tertentu dari payload; kunci dicek terhadap skema event. */
export function sseRef<S extends z.ZodObject>(
  _schema: S,
  ...keys: [keyof z.input<S> & string, ...(keyof z.input<S> & string)[]]
): SseProjection {
  const pick = z.object(Object.fromEntries(keys.map((k) => [k, z.uuid()])));
  return (payload) => SseRefSchema.parse(pick.parse(payload));
}

/** Kunci registry `Type@version` (ADR-001 §9: skema Zod per versi). */
export const eventKey = (type: string, version: number): string => `${type}@${String(version)}`;

const define = (d: EventDefinition): [string, EventDefinition] => [eventKey(d.type, d.version), d];

/**
 * Registry event outbox: setiap event yang ditulis `outbox.add` wajib terdaftar di sini (PLATFORM-006).
 * Versi baru = entri baru; entri lama dipertahankan sampai tidak ada event versi lama tertunda.
 */
export const EVENT_REGISTRY: ReadonlyMap<string, EventDefinition> = new Map([
  define({ ...TENANT_PROVISIONED, schema: TenantProvisionedV1Schema, emitter: 'platform' }),
  define({ ...OUTLET_CREATED, schema: OutletCreatedV1Schema, emitter: 'core-iam' }),
  define({
    ...SHIFT_OPENED,
    schema: ShiftOpenedV1Schema,
    emitter: 'core-shift',
    sse: sseRef(ShiftOpenedV1Schema, 'shiftId'),
  }),
  define({
    ...ORDER_SUBMITTED,
    schema: OrderSubmittedV1Schema,
    emitter: 'core-pos',
    sse: sseRef(OrderSubmittedV1Schema, 'orderId'),
  }),
  define({
    ...ORDER_PAID,
    schema: OrderPaidV1Schema,
    emitter: 'core-pos',
    sse: sseRef(OrderPaidV1Schema, 'orderId'),
  }),
]);
