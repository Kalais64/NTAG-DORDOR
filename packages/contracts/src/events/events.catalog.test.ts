import { describe, expect, it } from 'vitest';

import { EDGES, MODULES, validateMatrix } from '../modules/index.js';
import type { CatalogEntry } from '../modules/index.js';
import { EVENT_REGISTRY } from './registry.js';

describe('katalog event × matrix (PLATFORM-009 AC1)', () => {
  it('registry sah: setiap pendengar punya tepi ke pemancar; bawaan listeners = []', () => {
    expect(validateMatrix(MODULES, EDGES, EVENT_REGISTRY.values())).toEqual([]);
    expect(EVENT_REGISTRY.get('OrderPaid@1')?.listeners).toEqual([]);
    expect(EVENT_REGISTRY.get('OutletModuleEnabled@1')?.emitter).toBe('platform');
  });

  it('pendengar MOD_KDS untuk event MOD_TABLE_QR tanpa tepi → gagal menyebut tepi', () => {
    const ev: CatalogEntry = {
      type: 'TableOpened',
      version: 1,
      emitter: 'mod-table-qr',
      listeners: ['MOD_KDS'],
    };
    expect(validateMatrix(MODULES, EDGES, [ev])).toEqual([
      'MOD_KDS mendengar TableOpened@1 tanpa tepi MOD_KDS -> MOD_TABLE_QR',
    ]);
  });

  it('pendengar dengan tepi (requires/listens) dan event platform: sah', () => {
    const ok: CatalogEntry[] = [
      {
        type: 'OrderPaid',
        version: 1,
        emitter: 'core-pos',
        listeners: ['MOD_KDS', 'MOD_TABLE_QR'],
      },
      {
        type: 'GoodsReceived',
        version: 1,
        emitter: 'mod-procurement',
        listeners: ['MOD_ACCOUNTING'],
      },
      { type: 'OutletModuleEnabled', version: 1, emitter: 'platform', listeners: ['MOD_KDS'] },
    ];
    expect(validateMatrix(MODULES, EDGES, ok)).toEqual([]);
  });
});
