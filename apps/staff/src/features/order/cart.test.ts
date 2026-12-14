import { PosCatalogResponseSchema, UuidV7Schema } from '@seduhin/contracts';
import { E1_CATALOG } from '@seduhin/contracts/fixtures/e1';
import { describe, expect, it } from 'vitest';

import { uuidv7 } from '../../lib/uuidv7';
import {
  addVariant,
  changedLine,
  changeQty,
  emptyCart,
  isLocked,
  previewTotals,
  resolveKey,
  syncCartLines,
  type Cart,
} from './cart';

const catalogOf = (k: keyof typeof E1_CATALOG) => PosCatalogResponseSchema.parse(E1_CATALOG[k]);

function cartWith(k: keyof typeof E1_CATALOG, medium: number, large: number): Cart {
  const { products } = catalogOf(k);
  const p = products[0];
  if (!p) throw new Error('fixture kosong');
  const [m, l] = p.variants;
  let c = emptyCart();
  for (let i = 0; i < medium; i++) if (m) c = addVariant(c, p, m);
  for (let i = 0; i < large; i++) if (l) c = addVariant(c, p, l);
  return c;
}

describe('pratinjau total [CORE_POS-003 AC1]', () => {
  it('A·SNP exclude + SC 5% + bulat 500: 1 Medium + 1 Large', () => {
    const t = previewTotals(cartWith('A_SNP', 1, 1).lines, catalogOf('A_SNP').taxSettings);
    expect(t).toMatchObject({
      netTotal: 70000n,
      serviceCharge: 3500n,
      taxTotal: 7350n,
      rounding: -350n,
      payable: 80500n,
    });
  });

  it('B·SNP include: 2 Medium + 1 Large → Rp89.000, PB1 termasuk Rp8.091', () => {
    const t = previewTotals(cartWith('B_SNP', 2, 1).lines, catalogOf('B_SNP').taxSettings);
    expect(t).toMatchObject({ payable: 89000n, taxTotal: 8091n, rounding: 0n });
  });

  it('A·KMG default (tanpa SC, tanpa pembulatan): Rp77.000', () => {
    const t = previewTotals(cartWith('A_KMG', 1, 1).lines, catalogOf('A_KMG').taxSettings);
    expect(t).toMatchObject({ serviceCharge: 0n, taxTotal: 7000n, payable: 77000n });
  });

  it('keranjang kosong → null; qty 0 menghapus baris', () => {
    expect(previewTotals([], catalogOf('A_SNP').taxSettings)).toBeNull();
    const c = cartWith('A_SNP', 2, 0);
    const id = c.lines[0]?.variantId ?? '';
    expect(changeQty(c, id, -1).lines[0]?.qty).toBe(1);
    expect(changeQty(changeQty(c, id, -1), id, -1).lines).toHaveLength(0);
  });
});

describe('baris yang berubah (gulir + sorot) [CORE_POS-003]', () => {
  it('baris baru, qty naik/turun → id barisnya; hapus/kosongkan/tanpa perubahan → null', () => {
    const one = cartWith('A_SNP', 1, 0);
    const two = cartWith('A_SNP', 1, 1);
    const [m, l] = two.lines.map((x) => x.variantId);
    expect(changedLine(one.lines, two.lines)).toBe(l);
    expect(changedLine(two.lines, changeQty(two, m ?? '', 1).lines)).toBe(m);
    expect(changedLine(two.lines, changeQty(two, l ?? '', -1).lines)).toBeNull();
    expect(changedLine(cartWith('A_SNP', 2, 1).lines, two.lines)).toBe(m);
    expect(changedLine(two.lines, [])).toBeNull();
    expect(changedLine(two.lines, two.lines)).toBeNull();
  });
});

describe('kunci idempotensi [CORE_POS-003 AC3]', () => {
  const base = { ...cartWith('A_SNP', 1, 1), tendered: 100000n };

  it('kunci UUIDv7 baru saat Bayar pertama; dipakai ulang selama hasil belum pasti', () => {
    const first = resolveKey(base, uuidv7);
    expect(UuidV7Schema.safeParse(first.key).success).toBe(true);
    const sending = { ...base, pending: first };
    expect(isLocked(sending)).toBe(true);
    expect(resolveKey(sending, uuidv7).key).toBe(first.key);
    const uncertain = { ...base, pending: { ...first, state: 'uncertain' as const } };
    expect(resolveKey(uncertain, uuidv7).key).toBe(first.key);
  });

  it('setelah 4xx: tanpa perubahan → kunci lama; uang tunai/keranjang berubah → kunci baru', () => {
    const rejected = {
      ...base,
      pending: { ...resolveKey(base, uuidv7), state: 'rejected' as const },
    };
    expect(isLocked(rejected)).toBe(false);
    const key = rejected.pending.key;
    expect(resolveKey(rejected, uuidv7).key).toBe(key);
    expect(resolveKey({ ...rejected, tendered: 150000n }, uuidv7).key).not.toBe(key);
    expect(resolveKey({ ...rejected, lines: rejected.lines.slice(0, 1) }, uuidv7).key).not.toBe(
      key,
    );
  });
});

describe('syncCartLines [QA-SIT01-01]', () => {
  it('menyegarkan harga/nama varian dari katalog terbaru dan mempertahankan baris yang tak ada di katalog', () => {
    const cart = cartWith('A_KMG', 1, 1);
    const updated = catalogOf('A_KMG');
    const firstProduct = updated.products[0];
    if (!firstProduct) throw new Error('fixture kosong');
    const [m] = firstProduct.variants;
    if (!m) throw new Error('varian kosong');
    const nextCatalog = {
      ...updated,
      products: [
        {
          ...firstProduct,
          name: 'Aren Latte Baru',
          variants: [{ ...m, price: 40000n }],
        },
      ],
    };
    const synced = syncCartLines(cart.lines, nextCatalog);
    expect(synced[0]).toMatchObject({ productName: 'Aren Latte Baru', unitPrice: 40000n, qty: 1 });
    expect(synced[1]).toEqual(cart.lines[1]);
  });
});
