import { z } from 'zod';

import { CATALOG_CHANGED, CatalogChangedV1Schema } from '../catalog/events.js';
import { OUTLET_CREATED, OutletCreatedV1Schema } from '../iam/outlet.js';
import {
  OUTLET_MODULE_DISABLED,
  OUTLET_MODULE_ENABLED,
  OutletModuleDisabledV1Schema,
  OutletModuleEnabledV1Schema,
} from '../modules/index.js';
import type { ModuleCode } from '../modules/index.js';
import { TENANT_PROVISIONED, TenantProvisionedV1Schema } from '../platform/index.js';
import {
  ORDER_PAID,
  ORDER_SUBMITTED,
  OrderPaidV1Schema,
  OrderSubmittedV1Schema,
  TAX_SETTINGS_CHANGED,
  TaxSettingsChangedV1Schema,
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
  /**
   * Modul pendengar (PLATFORM-009), ditambah bersama handlernya. Wajib ada tepi pendengar → pemancar di `EDGES`
   * (kecuali pemancar `platform`); handler untuk pasangan di luar daftar ini = startup gagal.
   */
  readonly listeners: readonly ModuleCode[];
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

/**
 * Skema per kunci `Type@version`: sumber tipe statis (`EventKey`, `EventPayload`) untuk `@OutboxHandler`
 * (PLATFORM-007) dan sumber skema `EVENT_REGISTRY`. Event baru = entri di sini + `define` di bawah.
 */
const EVENT_SCHEMAS = {
  'TenantProvisioned@1': TenantProvisionedV1Schema,
  'OutletCreated@1': OutletCreatedV1Schema,
  'ShiftOpened@1': ShiftOpenedV1Schema,
  'OrderSubmitted@1': OrderSubmittedV1Schema,
  'OrderPaid@1': OrderPaidV1Schema,
  'TaxSettingsChanged@1': TaxSettingsChangedV1Schema,
  'OutletModuleEnabled@1': OutletModuleEnabledV1Schema,
  'OutletModuleDisabled@1': OutletModuleDisabledV1Schema,
  'CatalogChanged@1': CatalogChangedV1Schema,
} as const satisfies Record<string, z.ZodType>;

/** Kunci event terdaftar, mis. `'OrderPaid@1'`. */
export type EventKey = keyof typeof EVENT_SCHEMAS;
/** Payload bentuk domain (`z.output`) event `K`: bentuk yang diterima handler. */
export type EventPayload<K extends EventKey> = z.output<(typeof EVENT_SCHEMAS)[K]>;
type EventId<K extends EventKey = EventKey> = K extends `${infer T}@${infer V extends number}`
  ? { readonly type: T; readonly version: V }
  : never;

/** `type`/`version` harus kunci `EVENT_SCHEMAS` (galat tipe bila tidak); skema diambil dari sana. */
const define = (
  e: EventId,
  d: Omit<EventDefinition, 'type' | 'version' | 'schema' | 'listeners'> &
    Partial<Pick<EventDefinition, 'listeners'>>,
): [string, EventDefinition] => {
  const key = eventKey(e.type, e.version) as EventKey;
  return [
    key,
    { type: e.type, version: e.version, schema: EVENT_SCHEMAS[key], listeners: [], ...d },
  ];
};

/**
 * Registry event outbox: setiap event yang ditulis `outbox.add` wajib terdaftar di sini (PLATFORM-006).
 * Versi baru = entri baru; entri lama dipertahankan sampai tidak ada event versi lama tertunda.
 */
export const EVENT_REGISTRY: ReadonlyMap<string, EventDefinition> = new Map([
  define(TENANT_PROVISIONED, { emitter: 'platform' }),
  // CORE_POS-004: setelan bawaan outlet (handler `core-pos.outlet-defaults`, `core-shift.outlet-defaults`).
  define(OUTLET_CREATED, { emitter: 'core-iam', listeners: ['CORE_POS', 'CORE_SHIFT'] }),
  define(SHIFT_OPENED, { emitter: 'core-shift', sse: sseRef(ShiftOpenedV1Schema, 'shiftId') }),
  define(ORDER_SUBMITTED, { emitter: 'core-pos', sse: sseRef(OrderSubmittedV1Schema, 'orderId') }),
  define(ORDER_PAID, { emitter: 'core-pos', sse: sseRef(OrderPaidV1Schema, 'orderId') }),
  // CORE_POS-005: konsumen = relay SSE saja (POS mengambil ulang snapshot); modul yang kelak bereaksi menambah dirinya
  // ke `listeners` + `EDGES` di story-nya.
  define(TAX_SETTINGS_CHANGED, {
    emitter: 'core-pos',
    sse: sseRef(TaxSettingsChangedV1Schema, 'outletId'),
  }),
  // PLATFORM-010 AC6: staff app me-refetch `GET /outlets/:id/modules`. Ref hanya ID (SseRefSchema): kode modul tidak
  // ikut karena klien memuat ulang daftar penuh; tanpa `config`.
  define(OUTLET_MODULE_ENABLED, {
    emitter: 'platform',
    sse: sseRef(OutletModuleEnabledV1Schema, 'outletId'),
  }),
  define(OUTLET_MODULE_DISABLED, {
    emitter: 'platform',
    sse: sseRef(OutletModuleDisabledV1Schema, 'outletId'),
  }),
  // CORE_CATALOG-003: satu event per outlet tiap kenaikan `catalog_version`; staff app menarik snapshot katalog baru
  // (BP-02.S7). Tanpa pendengar modul.
  define(CATALOG_CHANGED, {
    emitter: 'core-catalog',
    sse: sseRef(CatalogChangedV1Schema, 'outletId'),
  }),
]);
