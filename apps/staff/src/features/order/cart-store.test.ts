// @vitest-environment jsdom
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { describe, expect, it } from 'vitest';

import '../../../test/harness';
import { db } from '../../lib/device';
import { lineKey } from './cart';
import { cartStore } from './cart-store';

describe('keranjang tersimpan di IndexedDB [CORE_POS-007]', () => {
  it('baris lama (sebelum modifier) tanpa `key`/`modifiers` dibaca sebagai [] dengan lineKey = variantId', async () => {
    const legacy = {
      lines: [
        {
          variantId: E1_IDS.catalogA.medium,
          productName: 'Aren Palm Latte',
          variantName: 'Medium',
          unitPrice: '32000',
          taxable: true,
          qty: 2,
        },
      ],
      tendered: null,
      serviceType: 'take_away',
      label: '',
      pending: null,
    };
    await db.cart.put({ id: 'current', data: JSON.stringify(legacy) });
    const [line] = (await cartStore.load()).lines;
    expect(line).toMatchObject({ key: E1_IDS.catalogA.medium, modifiers: [], unitPrice: 32000n });
  });

  it('modifier (bigint) bertahan setelah muat ulang dan kuncinya kanonik', async () => {
    const mods = [
      { optionId: 'b', groupName: 'G', optionName: 'B', priceDelta: 6000n, qty: 2 },
      { optionId: 'a', groupName: 'G', optionName: 'A', priceDelta: 0n, qty: 1 },
    ];
    const key = lineKey('v', mods);
    expect(key).toBe(lineKey('v', [...mods].reverse()));
    cartStore.update((c) => ({
      ...c,
      lines: [
        {
          key,
          variantId: 'v',
          productName: 'P',
          variantName: 'V',
          unitPrice: 1000n,
          taxable: true,
          qty: 1,
          modifiers: mods,
        },
      ],
    }));
    await cartStore.flush();
    const [line] = (await cartStore.load()).lines;
    expect(line?.key).toBe(key);
    expect(line?.modifiers).toEqual(mods);
  });
});
