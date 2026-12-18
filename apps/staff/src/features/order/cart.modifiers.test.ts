import { CreateCashOrderRequestSchema, PosCatalogResponseSchema } from '@seduhin/contracts';
import { E1_CATALOG } from '@seduhin/contracts/fixtures/e1';
import { describe, expect, it } from 'vitest';

import {
  addVariant,
  emptyCart,
  lineKey,
  modifiersTotal,
  orderRequest,
  previewTotals,
  replaceLine,
  syncCartLines,
} from './cart';

const base = PosCatalogResponseSchema.parse(E1_CATALOG.A_SNP);
const G_SUSU = '01a22ee6-b000-7000-8000-000000a09001';
const O_FRESH = '01a22ee6-b000-7000-8000-000000a08001';
const O_OAT = '01a22ee6-b000-7000-8000-000000a08002';
const G_SHOT = '01a22ee6-b000-7000-8000-000000a09003';
const O_SHOT = '01a22ee6-b000-7000-8000-000000a08007';

const productWithMods = () => {
  const p = base.products[0];
  if (!p) throw new Error('fixture kosong');
  return {
    ...p,
    modifierGroups: [
      {
        id: G_SUSU,
        name: 'Susu',
        minSelect: 1,
        maxSelect: 1,
        maxQtyPerOption: 1,
        options: [
          { id: O_FRESH, name: 'Fresh Milk', priceDelta: 0n, isDefault: true },
          { id: O_OAT, name: 'Oat Milk', priceDelta: 8000n, isDefault: false },
        ],
      },
      {
        id: G_SHOT,
        name: 'Ekstra Shot',
        minSelect: 0,
        maxSelect: 2,
        maxQtyPerOption: 2,
        options: [{ id: O_SHOT, name: 'Extra Shot', priceDelta: 6000n, isDefault: false }],
      },
    ],
  };
};

describe('keranjang dengan modifier [CORE_POS-007]', () => {
  it('lineKey kanonik tidak bergantung urutan opsi; kombinasi sama digabung, berbeda terpisah', () => {
    const p = productWithMods();
    const large = p.variants[1];
    if (!large) throw new Error('varian kosong');

    expect(
      lineKey(large.id, [
        { optionId: O_SHOT, qty: 2 },
        { optionId: O_OAT, qty: 1 },
      ]),
    ).toBe(
      lineKey(large.id, [
        { optionId: O_OAT, qty: 1 },
        { optionId: O_SHOT, qty: 2 },
      ]),
    );

    let cart = emptyCart();
    cart = addVariant(cart, p, large, [
      { optionId: O_OAT, qty: 1 },
      { optionId: O_SHOT, qty: 2 },
    ]);
    cart = addVariant(cart, p, large, [
      { optionId: O_SHOT, qty: 2 },
      { optionId: O_OAT, qty: 1 },
    ]);
    cart = addVariant(cart, p, large, [{ optionId: O_FRESH, qty: 1 }]);
    expect(cart.lines).toHaveLength(2);
    expect(cart.lines[0]?.qty).toBe(2);
    expect(modifiersTotal(cart.lines[0]?.modifiers ?? [])).toBe(20000n);
    expect(cart.lines[1]?.qty).toBe(1);

    // 2× Large (38.000) + 20.000 modifier = 116.000 + SC 5.800 + PB1 12.180 - 480 = 133.500 (AC1)
    const totals = previewTotals(cart.lines.slice(0, 1), base.taxSettings);
    expect(totals).toMatchObject({
      netTotal: 116000n,
      serviceCharge: 5800n,
      taxTotal: 12180n,
      rounding: -480n,
      payable: 133500n,
    });
  });

  it('replaceLine menggabung jumlah bila hasil edit identik dengan baris lain', () => {
    const p = productWithMods();
    const large = p.variants[1];
    if (!large) throw new Error('varian kosong');
    let cart = addVariant(emptyCart(), p, large, [{ optionId: O_OAT, qty: 1 }]);
    cart = addVariant(cart, p, large, [{ optionId: O_FRESH, qty: 1 }]);
    const secondKey = cart.lines[1]?.key ?? '';
    cart = replaceLine(cart, secondKey, p, large, [{ optionId: O_OAT, qty: 1 }]);
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0]?.qty).toBe(2);
  });

  it('syncCartLines menyegarkan priceDelta opsi dan orderRequest lolos skema strict tanpa harga', () => {
    const p = productWithMods();
    const large = p.variants[1];
    if (!large) throw new Error('varian kosong');
    const cart = {
      ...addVariant(emptyCart(), p, large, [{ optionId: O_OAT, qty: 1 }]),
      tendered: 100000n,
    };
    const updatedCatalog = {
      ...base,
      products: [
        {
          ...p,
          modifierGroups: p.modifierGroups.map((g) => ({
            ...g,
            options: g.options.map((o) => (o.id === O_OAT ? { ...o, priceDelta: 10000n } : o)),
          })),
        },
      ],
    };
    const synced = syncCartLines(cart.lines, updatedCatalog);
    expect(synced[0]?.modifiers[0]?.priceDelta).toBe(10000n);

    const encoded = CreateCashOrderRequestSchema.encode(orderRequest(cart, 52500n));
    expect(CreateCashOrderRequestSchema.safeParse(encoded).success).toBe(true);
    expect(encoded.expectedTotal).toBe(52500);
    expect(encoded.lines[0]).toEqual({
      variantId: large.id,
      qty: 1,
      modifiers: [{ optionId: O_OAT, qty: 1 }],
    });
  });
});
