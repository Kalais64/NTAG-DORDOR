import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { E1_CATALOG } from '../fixtures/e1.js';
import { PosCatalogResponseSchema } from './index.js';

const S = PosCatalogResponseSchema;

describe('catalog contracts (CORE_CATALOG-001)', () => {
  it('GET /pos/catalog: decode harga ke bigint dan round-trip ke JSON', () => {
    const a = z.decode(S, E1_CATALOG.A_SNP);
    expect(a.products[0]?.variants.map((v) => v.price)).toEqual([32000n, 38000n]);
    expect(a.taxSettings).toMatchObject({ scBp: 500, cashRoundingUnit: 500, version: 1 });
    for (const c of Object.values(E1_CATALOG)) expect(z.encode(S, z.decode(S, c))).toEqual(c);
  });

  it('taxSettings respons toleran: field ekstra diterima lalu dibuang (strip)', () => {
    const base = E1_CATALOG.A_SNP;
    const extra = {
      ...base,
      taxSettings: { ...base.taxSettings, futureFlag: true, tenantId: 'x' },
    };
    const r = z.safeDecode(S, extra);
    expect(r.success).toBe(true);
    expect(r.data?.taxSettings).not.toHaveProperty('futureFlag');
    expect(r.data?.taxSettings).not.toHaveProperty('tenantId');
  });

  it('menolak harga bukan Rupiah, varian kosong, dan setelan pajak tanpa versi/di luar rentang', () => {
    const base = E1_CATALOG.A_SNP;
    const p = base.products[0];
    if (!p) throw new Error('fixture');
    const withVariant = (price: unknown) => ({
      ...base,
      products: [{ ...p, variants: [{ ...p.variants[0], price }] }],
    });
    const bad = [
      withVariant(32000.5),
      withVariant('32000'),
      withVariant(-1),
      { ...base, products: [{ ...p, variants: [] }] },
      { ...base, taxSettings: { ...base.taxSettings, version: undefined } },
      { ...base, taxSettings: { ...base.taxSettings, taxBp: 1100 } },
    ];
    for (const b of bad) expect(z.safeDecode(S, b as z.input<typeof S>).success).toBe(false);
  });
});
