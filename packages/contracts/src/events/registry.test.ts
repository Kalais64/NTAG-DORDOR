import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import { ORDER_PAID } from '../pos/events.js';
import type { OrderPaidV1 } from '../pos/events.js';
import { EVENT_REGISTRY, eventKey } from './registry.js';
import type { EventKey, EventPayload } from './registry.js';

describe('EVENT_REGISTRY (PLATFORM-006)', () => {
  it('berisi event yang sudah dipancarkan, kunci = Type@version', () => {
    expect([...EVENT_REGISTRY.keys()].sort()).toEqual([
      'CatalogChanged@1',
      'OrderPaid@1',
      'OrderSubmitted@1',
      'OutletCreated@1',
      'OutletModuleDisabled@1',
      'OutletModuleEnabled@1',
      'ShiftOpened@1',
      'TaxSettingsChanged@1',
      'TenantProvisioned@1',
    ]);
    for (const [key, d] of EVENT_REGISTRY) expect(key).toBe(eventKey(d.type, d.version));
  });

  it('versi tak dikenal tidak ada; skema menolak payload rusak', () => {
    expect(EVENT_REGISTRY.get(eventKey(ORDER_PAID.type, 2))).toBeUndefined();
    const paid = EVENT_REGISTRY.get('OrderPaid@1');
    expect(paid?.emitter).toBe('core-pos');
    expect(() => z.encode(paid?.schema ?? z.never(), { orderId: 'x' })).toThrow();
  });

  it('tipe EventKey/EventPayload (PLATFORM-007) sama dengan isi registry', () => {
    const keys = [
      'CatalogChanged@1',
      'OrderPaid@1',
      'OrderSubmitted@1',
      'OutletCreated@1',
      'OutletModuleDisabled@1',
      'OutletModuleEnabled@1',
      'ShiftOpened@1',
      'TaxSettingsChanged@1',
      'TenantProvisioned@1',
    ] as const satisfies readonly EventKey[];
    expectTypeOf<EventKey>().toEqualTypeOf<(typeof keys)[number]>();
    expectTypeOf<EventPayload<'OrderPaid@1'>>().toEqualTypeOf<OrderPaidV1>();
    expect([...EVENT_REGISTRY.keys()].sort()).toEqual([...keys]);
    for (const k of keys) expect(EVENT_REGISTRY.get(k)?.schema).toBeDefined();
  });
});
