import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PosCatalogResponseSchema } from '../catalog/index.js';
import { DeviceTokenClaimsSchema } from '../iam/index.js';
import { CreateCashOrderResponseSchema } from '../pos/orders.js';
import { applyCashRounding, computeOrderTotals } from '../pos/pricing/index.js';
import {
  base64UrlAscii,
  E1_ACCESS_CLAIMS_SARI,
  E1_CATALOG,
  E1_DEVICE_CLAIMS,
  E1_DEVICE_TOKENS,
  E1_IDS,
  E1_ORDER,
} from './e1.js';

describe('fixtures/e1', () => {
  it('semua ID adalah UUIDv7 unik', () => {
    const ids = Object.values(E1_IDS).flatMap((v) =>
      typeof v === 'string' ? [v] : Object.values(v),
    );
    expect(ids.length).toBeGreaterThan(25);
    for (const id of ids) expect(z.uuid({ version: 'v7' }).parse(id)).toBe(id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('base64UrlAscii sesuai RFC 4648 §5 tanpa padding', () => {
    const cases = [
      ['', ''],
      ['f', 'Zg'],
      ['fo', 'Zm8'],
      ['foo', 'Zm9v'],
      ['foob', 'Zm9vYg'],
    ];
    for (const [i, o] of cases) expect(base64UrlAscii(i ?? '')).toBe(o);
    expect(base64UrlAscii('?>?')).toBe('Pz4_');
  });

  it('token perangkat berbentuk JWT dan payload-nya = klaim fixture', () => {
    const tok = E1_DEVICE_TOKENS.A_SNP_K1.split('.');
    expect(tok).toHaveLength(3);
    expect(tok[1]).toBe(base64UrlAscii(JSON.stringify(E1_DEVICE_CLAIMS.A_SNP_K1)));
    expect(DeviceTokenClaimsSchema.parse(E1_DEVICE_CLAIMS.B_SNP_K9).ver).toBe(2);
  });

  it('access token Sari berlaku 15 menit sejak 2026-12-02T01:00Z', () => {
    expect(E1_ACCESS_CLAIMS_SARI.iat * 1000).toBe(Date.UTC(2026, 11, 2, 1));
    expect(E1_ACCESS_CLAIMS_SARI.exp - E1_ACCESS_CLAIMS_SARI.iat).toBe(900);
  });

  // Fixture respons order harus sama dengan pricing CORE_POS-001 atas katalog fixture.
  it.each([
    ['A_SNP', E1_ORDER.requestA_SNP, E1_ORDER.responseA_SNP],
    ['B_SNP', E1_ORDER.requestB_SNP, E1_ORDER.responseB_SNP],
  ] as const)('totals %s = computeOrderTotals + applyCashRounding', (outlet, req, res) => {
    const cat = z.decode(PosCatalogResponseSchema, E1_CATALOG[outlet]);
    const variants = cat.products.flatMap((p) => p.variants.map((v) => ({ ...v, p })));
    const lines = req.lines.map((l, i) => {
      const v = variants.find((x) => x.id === l.variantId);
      if (!v) throw new Error(`varian ${l.variantId} tidak ada di katalog fixture`);
      const qty = String(l.qty);
      return { lineNo: i + 1, unitPrice: v.price, qty, taxable: v.p.taxable, itemDiscount: 0n };
    });
    const settings = cat.taxSettings; // `version` diabaikan pricing.
    const t = computeOrderTotals({ lines, orderDiscount: 0n, settings });
    const r = applyCashRounding(t.total, settings, 'cash');
    const o = z.decode(CreateCashOrderResponseSchema, res).order;
    expect(o.totals).toEqual({
      gross: t.grossTotal,
      discount: t.discountTotal,
      net: t.netTotal,
      taxableNet: t.taxableNetTotal,
      serviceCharge: t.serviceCharge,
      tax: t.taxTotal,
      rounding: r.rounding,
      grandTotal: r.payable,
      paid: r.payable,
    });
    expect(o.lines.map((l) => [l.gross, l.net])).toEqual(t.lines.map((l) => [l.gross, l.net]));
    expect(o.payment.amount).toBe(r.payable);
    expect(o.payment.change).toBe(o.payment.tendered - r.payable);
    expect(o.taxSnapshot).toEqual(cat.taxSettings);
  });

  it('katalog A_KMG (setelan default): 1 Medium + 1 Large = 77.000 (E1-seed §Angka acuan)', () => {
    const cat = z.decode(PosCatalogResponseSchema, E1_CATALOG.A_KMG);
    const prices = cat.products[0]?.variants.map((v) => v.price) ?? [];
    const lines = prices.map((unitPrice, i) => ({
      lineNo: i + 1,
      unitPrice,
      qty: '1',
      taxable: true,
      itemDiscount: 0n,
    }));
    const t = computeOrderTotals({ lines, orderDiscount: 0n, settings: cat.taxSettings });
    expect([t.netTotal, t.serviceCharge, t.taxTotal, t.total]).toEqual([70000n, 0n, 7000n, 77000n]);
    expect(applyCashRounding(t.total, cat.taxSettings, 'cash').payable).toBe(77000n);
  });
});
