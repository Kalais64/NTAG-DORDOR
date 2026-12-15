// CORE_POS-007 · kontrak modifier di order + PRICE_CHANGED + OrderSubmitted@1 aditif + catalogVersion.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PosCatalogResponseSchema } from '../catalog/index.js';
import { ApiErrorSchema, ERROR_STATUS } from '../common/http.js';
import { E1_CATALOG, E1_IDS, E1_ORDER } from '../fixtures/e1.js';
import { OrderSubmittedV1Schema } from './events.js';
import { CreateCashOrderRequestSchema, CreateCashOrderResponseSchema } from './orders.js';

const Req = CreateCashOrderRequestSchema;
const req = E1_ORDER.requestA_SNP;
const OPT = '01900000-0000-7000-8000-0000000000a1';
const line0 = { variantId: E1_IDS.catalogA.large, qty: 2 };

describe('POST /pos/orders modifier (CORE_POS-007)', () => {
  it('request: modifiers & expectedTotal opsional; expectedTotal → bigint; round-trip', () => {
    const body = {
      ...req,
      lines: [{ ...line0, modifiers: [{ optionId: OPT, qty: 2 }] }],
      expectedTotal: 133500,
    };
    const d = z.decode(Req, body);
    expect(d.expectedTotal).toBe(133500n);
    expect(d.lines[0]?.modifiers).toEqual([{ optionId: OPT, qty: 2 }]);
    expect(z.encode(Req, d)).toEqual(body);
    expect(z.decode(Req, req).lines[0]?.modifiers).toBeUndefined();
  });

  it.each([
    [
      'priceDelta di modifier (strict)',
      [{ ...line0, modifiers: [{ optionId: OPT, qty: 1, priceDelta: 0 }] }],
    ],
    ['unitPrice di baris', [{ ...line0, unitPrice: 38000 }]],
    ['modifiersTotal di baris', [{ ...line0, modifiersTotal: 0 }]],
    ['qty opsi 0', [{ ...line0, modifiers: [{ optionId: OPT, qty: 0 }] }]],
    ['qty opsi 11', [{ ...line0, modifiers: [{ optionId: OPT, qty: 11 }] }]],
    ['optionId bukan uuid', [{ ...line0, modifiers: [{ optionId: 'oat', qty: 1 }] }]],
  ])('request menolak: %s', (_n, lines) => {
    expect(z.safeDecode(Req, { ...req, lines }).success).toBe(false);
  });

  it.each([-1, 1.5, '133500'])('request menolak expectedTotal %s', (expectedTotal) => {
    expect(Req.safeParse({ ...req, expectedTotal }).success).toBe(false);
  });

  it('response: modifiersTotal + modifiers (salinan nama & harga) round-trip; field lama tetap valid', () => {
    const fx = E1_ORDER.responseA_SNP;
    const old = {
      lineNo: 1,
      productName: 'Aren Palm Latte',
      variantName: 'Large',
      unitPrice: 38000,
      qty: 2,
      gross: 116000,
      discount: 0,
      net: 116000,
    };
    const l = {
      ...old,
      modifiersTotal: 20000,
      modifiers: [
        { optionId: OPT, groupName: 'Susu', optionName: 'Oat Milk', priceDelta: 8000, qty: 1 },
      ],
    };
    const wire = { order: { ...fx.order, lines: [l] } };
    const d = z.decode(CreateCashOrderResponseSchema, wire);
    expect(d.order.lines[0]?.modifiersTotal).toBe(20000n);
    expect(d.order.lines[0]?.modifiers?.[0]?.priceDelta).toBe(8000n);
    expect(z.encode(CreateCashOrderResponseSchema, d)).toEqual(wire);
    const oldWire = { order: { ...fx.order, lines: [old] } };
    expect(CreateCashOrderResponseSchema.safeParse(oldWire).success).toBe(true);
  });
});

describe('PRICE_CHANGED (CORE_POS-007)', () => {
  it('409 dengan payable bigint + versi katalog & pajak', () => {
    expect(ERROR_STATUS.PRICE_CHANGED).toBe(409);
    const e = ApiErrorSchema.parse({
      code: 'PRICE_CHANGED',
      message: 'x',
      details: { payable: 133500, catalogVersion: 2, taxSettingsVersion: 1 },
    });
    expect(e).toMatchObject({ details: { payable: 133500n, catalogVersion: 2 } });
  });

  it('menolak tanpa details atau versi 0', () => {
    expect(ApiErrorSchema.safeParse({ code: 'PRICE_CHANGED', message: 'x' }).success).toBe(false);
    const details = { payable: 1, catalogVersion: 0, taxSettingsVersion: 1 };
    const r = ApiErrorSchema.safeParse({ code: 'PRICE_CHANGED', message: 'x', details });
    expect(r.success).toBe(false);
  });
});

describe('OrderSubmitted@1 + GET /pos/catalog (CORE_POS-007)', () => {
  const base = {
    orderId: E1_IDS.order.A_SNP,
    outletId: E1_IDS.outlet.A_SNP,
    businessDate: '2026-12-02',
  };
  const ln = { orderLineId: OPT, productId: OPT, variantId: OPT, qty: 1 };

  it('modifiers opsional per baris (kompatibel v1), tanpa harga', () => {
    expect(OrderSubmittedV1Schema.safeParse({ ...base, lines: [ln] }).success).toBe(true);
    const m = { optionId: OPT, groupName: 'Susu', optionName: 'Oat Milk', qty: 1 };
    const parsed = OrderSubmittedV1Schema.parse({ ...base, lines: [{ ...ln, modifiers: [m] }] });
    expect(parsed.lines[0]?.modifiers).toEqual([m]);
    const bad = { ...base, lines: [{ ...ln, modifiers: [{ ...m, qty: 0 }] }] };
    expect(OrderSubmittedV1Schema.safeParse(bad).success).toBe(false);
  });

  it('catalogVersion wajib int ≥1', () => {
    expect(PosCatalogResponseSchema.parse(E1_CATALOG.A_SNP).catalogVersion).toBe(1);
    const old = Object.fromEntries(
      Object.entries(E1_CATALOG.A_SNP).filter(([k]) => k !== 'catalogVersion'),
    );
    expect(PosCatalogResponseSchema.safeParse(old).success).toBe(false);
    const zero = { ...E1_CATALOG.A_SNP, catalogVersion: 0 };
    expect(PosCatalogResponseSchema.safeParse(zero).success).toBe(false);
  });
});
