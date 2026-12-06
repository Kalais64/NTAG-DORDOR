import type { z } from 'zod';

import { TENANT_PROVISIONED, TenantProvisionedV1Schema } from '../platform/index.js';
import {
  ORDER_PAID,
  ORDER_SUBMITTED,
  OrderPaidV1Schema,
  OrderSubmittedV1Schema,
} from '../pos/events.js';
import { SHIFT_OPENED, ShiftOpenedV1Schema } from '../shift/index.js';

/** Pemancar event: lapisan platform atau satu modul ERP (nama folder `apps/api/src/modules/<x>`). */
export type EventEmitterModule = 'platform' | `core-${string}` | `mod-${string}`;

export interface EventDefinition {
  readonly type: string;
  readonly version: number;
  /** Payload jsonb = bentuk wire (`z.input`); kode memegang bentuk domain (`z.output`), outbox meng-`encode`. */
  readonly schema: z.ZodType;
  readonly emitter: EventEmitterModule;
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
  define({ ...SHIFT_OPENED, schema: ShiftOpenedV1Schema, emitter: 'core-shift' }),
  define({ ...ORDER_SUBMITTED, schema: OrderSubmittedV1Schema, emitter: 'core-pos' }),
  define({ ...ORDER_PAID, schema: OrderPaidV1Schema, emitter: 'core-pos' }),
]);
