import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { E1_IDS, E1_ORDER } from '../fixtures/e1.js';
import { CreateCashOrderRequestSchema, CreateCashOrderResponseSchema } from './orders.js';
import { DEFAULT_OUTLET_TAX_SETTINGS, OutletTaxSettingsSchema } from './tax-settings.js';

const Req = CreateCashOrderRequestSchema;
const Res = CreateCashOrderResponseSchema;
const req = E1_ORDER.requestA_SNP;
const res = E1_ORDER.responseA_SNP;

describe('pos orders contract (CORE_POS-002)', () => {
  it('request: decode tendered ke bigint, round-trip', () => {
    expect(z.decode(Req, req).payment.tendered).toBe(100000n);
    expect(z.encode(Req, z.decode(Req, req))).toEqual(req);
    expect(z.encode(Req, z.decode(Req, E1_ORDER.requestB_SNP))).toEqual(E1_ORDER.requestB_SNP);
  });

  it.each([
    ['unitPrice di baris (strict)', { lines: [{ ...req.lines[0], unitPrice: 1 }] }],
    ['field asing di root', { tenantId: E1_IDS.tenant.A }],
    ['qty 0', { lines: [{ variantId: E1_IDS.catalogA.medium, qty: 0 }] }],
    ['qty 1000', { lines: [{ variantId: E1_IDS.catalogA.medium, qty: 1000 }] }],
    ['qty pecahan', { lines: [{ variantId: E1_IDS.catalogA.medium, qty: 1.5 }] }],
    ['tanpa baris', { lines: [] }],
    ['101 baris', { lines: Array.from({ length: 101 }, () => req.lines[0]) }],
    ['variantId bukan uuid', { lines: [{ variantId: 'medium', qty: 1 }] }],
    ['label > 40', { label: 'x'.repeat(41) }],
    ['label kosong', { label: '   ' }],
    ['serviceType delivery', { serviceType: 'delivery' }],
    ['payment non-tunai', { payment: { kind: 'qris', tendered: 100000 } }],
    ['tendered negatif', { payment: { kind: 'cash', tendered: -1 } }],
    ['tendered string', { payment: { kind: 'cash', tendered: '100000' } }],
  ])('request menolak: %s', (_name, patch) => {
    expect(z.safeDecode(Req, { ...req, ...patch } as z.input<typeof Req>).success).toBe(false);
  });

  it('request menolak karakter kontrol (NUL/ESC-POS/C0/DEL/C1) & baris baru di label (QA-POS006-01)', () => {
    const NUL = String.fromCharCode(0x00);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);
    for (const label of [
      NUL,
      `Meja${NUL}1`,
      `${ESC}@Meja 1`,
      `Meja${GS}V\x01`,
      `A${DEL}B`,
      'Meja\t1',
      'Meja\n1',
      'Meja\r1',
      'Meja\u00851',
      'Meja\u009b31m1',
      'Meja\u20281',
      'Meja\u20291',
    ]) {
      expect([label, z.safeDecode(Req, { ...req, label }).success]).toEqual([label, false]);
    }
  });

  it('response: decode uang ke bigint (rounding bertanda), round-trip', () => {
    const o = z.decode(Res, res).order;
    expect(o.totals.rounding).toBe(-350n);
    expect(o.totals.grandTotal).toBe(80500n);
    expect(o.payment.change).toBe(19500n);
    expect(z.encode(Res, z.decode(Res, res))).toEqual(res);
    expect(z.encode(Res, z.decode(Res, E1_ORDER.responseB_SNP))).toEqual(E1_ORDER.responseB_SNP);
  });

  it('response menolak rounding positif, nomor nota salah, status selain paid', () => {
    const o = res.order;
    const bad = [
      { order: { ...o, totals: { ...o.totals, rounding: 350 } } },
      { order: { ...o, receiptNo: 'SNP-K1-1' } },
      { order: { ...o, receiptNo: 'snp-k1-0001' } },
      { order: { ...o, status: 'open' } },
      { order: { ...o, lines: [] } },
      { order: { ...o, taxSnapshot: { ...o.taxSnapshot, version: 0 } } },
    ];
    for (const b of bad) expect(z.safeDecode(Res, b as z.input<typeof Res>).success).toBe(false);
    expect(Res.safeParse({ order: { ...o, receiptNo: 'SNP-K1-10000' } }).success).toBe(true);
  });

  it('response: taxSnapshot toleran field ekstra (strip), input pricing tetap strict', () => {
    const o = res.order;
    const withExtra = { order: { ...o, taxSnapshot: { ...o.taxSnapshot, futureFlag: 1 } } };
    const r = z.safeDecode(Res, withExtra);
    expect(r.success).toBe(true);
    expect(r.data?.order.taxSnapshot).not.toHaveProperty('futureFlag');
    expect(OutletTaxSettingsSchema.safeParse(DEFAULT_OUTLET_TAX_SETTINGS).success).toBe(true);
    const strictExtra = { ...DEFAULT_OUTLET_TAX_SETTINGS, futureFlag: 1 };
    expect(OutletTaxSettingsSchema.safeParse(strictExtra).success).toBe(false);
  });
});
