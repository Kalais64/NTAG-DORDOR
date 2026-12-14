import { describe, expect, it } from 'vitest';

import { EVENT_REGISTRY } from '../events/registry.js';
import { CATALOG_CHANGED, CatalogChangedV1Schema } from './events.js';

const outletId = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('CatalogChanged@1 (CORE_CATALOG-003)', () => {
  it('terdaftar: pemancar core-catalog, tanpa pendengar, proyeksi SSE {outletId}', () => {
    const def = EVENT_REGISTRY.get(`${CATALOG_CHANGED.type}@${String(CATALOG_CHANGED.version)}`);
    expect(def?.emitter).toBe('core-catalog');
    expect(def?.listeners).toEqual([]);
    expect(def?.sse?.({ outletId, reason: 'modifier_change' })).toEqual({ outletId });
  });

  it('payload: outletId UUID + reason dari daftar; lainnya ditolak', () => {
    expect(CatalogChangedV1Schema.parse({ outletId, reason: 'modifier_change' })).toEqual({
      outletId,
      reason: 'modifier_change',
    });
    expect(CatalogChangedV1Schema.parse({ outletId, reason: 'csv_import' }).reason).toBe(
      'csv_import',
    );
    for (const bad of [
      { outletId: 'x', reason: 'modifier_change' },
      { outletId, reason: 'price_change' },
      { outletId },
    ])
      expect(CatalogChangedV1Schema.safeParse(bad).success).toBe(false);
  });
});
