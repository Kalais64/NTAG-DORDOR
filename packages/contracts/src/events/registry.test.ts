import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ORDER_PAID } from '../pos/events.js';
import { EVENT_REGISTRY, eventKey } from './registry.js';

describe('EVENT_REGISTRY (PLATFORM-006)', () => {
  it('berisi event yang sudah dipancarkan, kunci = Type@version', () => {
    expect([...EVENT_REGISTRY.keys()].sort()).toEqual([
      'OrderPaid@1',
      'OrderSubmitted@1',
      'OutletCreated@1',
      'ShiftOpened@1',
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
});
