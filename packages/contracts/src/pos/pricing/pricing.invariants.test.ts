// AC4 CORE_POS-001: alokasi diskon order + invarian pada keranjang acak berbenih.
import { describe, expect, it } from 'vitest';

import type { OutletTaxSettings } from '../tax-settings.js';
import {
  applyCashRounding,
  computeOrderTotals,
  PricingInputSchema,
  type PricingInput,
  type PricingLineInput,
} from './index.js';

const base: OutletTaxSettings = {
  priceIncludesTax: false,
  taxBp: 1000,
  scBp: 500,
  scBase: 'after_discount',
  taxOnServiceCharge: true,
  cashRoundingMode: 'none',
  cashRoundingUnit: 100,
};

const ln = (lineNo: number, price: number, taxable = true, itemDiscount = 0): PricingLineInput => ({
  lineNo,
  unitPrice: BigInt(price),
  qty: '1',
  taxable,
  itemDiscount: BigInt(itemDiscount),
});

const discounts = (input: PricingInput) =>
  computeOrderTotals(input).lines.map((l) => [l.lineNo, l.discount]);

describe('pricing.invariants — alokasi diskon order (AC4)', () => {
  it('E-2: 10.000 → 4.571 / 5.429', () => {
    const lines = [ln(1, 32_000), ln(2, 38_000)];
    expect(discounts({ lines, orderDiscount: 10_000n, settings: base })).toEqual([
      [1, 4_571n],
      [2, 5_429n],
    ]);
  });

  it('I-7: 1.000 → 730 / 270', () => {
    const lines = [ln(1, 33_333), ln(2, 12_345, false)];
    const s = { ...base, priceIncludesTax: true };
    expect(discounts({ lines, orderDiscount: 1_000n, settings: s })).toEqual([
      [1, 730n],
      [2, 270n],
    ]);
  });

  it('I-5: 5.500 → 3.000 / 2.500 (tanpa sisa)', () => {
    const lines = [ln(1, 30_000), ln(2, 25_000)];
    expect(discounts({ lines, orderDiscount: 5_500n, settings: base })).toEqual([
      [1, 3_000n],
      [2, 2_500n],
    ]);
  });

  it('dialokasikan ke net setelah diskon item; diskon baris = item + porsi order', () => {
    // net awal 20.000 / 10.000 → order 3.000 dibagi 2.000 / 1.000.
    const lines = [ln(1, 25_000, true, 5_000), ln(2, 10_000)];
    expect(discounts({ lines, orderDiscount: 3_000n, settings: base })).toEqual([
      [1, 7_000n],
      [2, 1_000n],
    ]);
  });

  it('seri pecahan → line_no terkecil, tidak bergantung urutan masukan', () => {
    const lines = [ln(3, 10_000), ln(1, 10_000), ln(2, 10_000)];
    expect(discounts({ lines, orderDiscount: 100n, settings: base })).toEqual([
      [3, 33n],
      [1, 34n],
      [2, 33n],
    ]);
  });

  it('baris dengan net 0 tidak menerima sisa rupiah', () => {
    const lines = [ln(1, 5_000, true, 5_000), ln(2, 10_000), ln(3, 20_000)];
    expect(discounts({ lines, orderDiscount: 1_000n, settings: base })).toEqual([
      [1, 5_000n],
      [2, 333n],
      [3, 667n],
    ]);
  });
});

/** PRNG berbenih (mulberry32) — hanya untuk membangkitkan bilangan bulat masukan test. */
function rng(seed: number) {
  let a = seed >>> 0;
  return (n: number): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

const UNITS = [100, 500, 1000] as const;
const QTYS = ['1', '2', '3', '0.5', '1.25', '0.3333', '12'] as const;

function randomCart(next: (n: number) => number): PricingInput {
  const settings: OutletTaxSettings = {
    priceIncludesTax: next(2) === 1,
    taxBp: next(1001),
    scBp: next(4) === 0 ? 0 : next(2001),
    scBase: next(2) === 1 ? 'after_discount' : 'before_discount',
    taxOnServiceCharge: next(2) === 1,
    cashRoundingMode: next(2) === 1 ? 'down' : 'none',
    cashRoundingUnit: UNITS[next(3)] ?? 100,
  };
  const count = 1 + next(6);
  const lines: PricingLineInput[] = [];
  let net = 0n;
  for (let i = 0; i < count; i++) {
    const unitPrice = BigInt(next(150_000));
    const qty = QTYS[next(QTYS.length)] ?? '1';
    const [whole = '0', frac = ''] = qty.split('.');
    const scaled = BigInt(whole) * 10_000n + BigInt(frac.padEnd(4, '0'));
    const gross = (2n * unitPrice * scaled + 10_000n) / 20_000n;
    const itemDiscount = next(4) === 0 ? BigInt(next(Number(gross) + 1)) : 0n;
    net += gross - itemDiscount;
    lines.push({ lineNo: i + 1, unitPrice, qty, taxable: next(3) > 0, itemDiscount });
  }
  const orderDiscount = next(3) === 0 ? BigInt(next(Number(net) + 1)) : 0n;
  return { lines, orderDiscount, settings };
}

/** Nama invarian AC4 yang dilanggar untuk satu keranjang (kosong = semua terpenuhi). */
function violations(input: PricingInput): string[] {
  const r = computeOrderTotals(input);
  const s = input.settings;
  const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
  const values = [
    r.grossTotal,
    r.discountTotal,
    r.netTotal,
    r.taxableNetTotal,
    r.serviceCharge,
    r.taxMenu,
    r.taxOnServiceCharge,
    r.taxTotal,
    r.total,
    ...r.lines.flatMap((l) => [l.gross, l.discount, l.net]),
  ];
  const scTaxCap = (2n * r.serviceCharge * BigInt(s.taxBp) + 10_000n) / 20_000n;
  const unit = BigInt(s.cashRoundingUnit);
  const cash = applyCashRounding(r.total, s, 'cash');
  const nonCash = applyCashRounding(r.total, s, 'non_cash');
  const checks: [string, boolean][] = [
    ['bigint ≥ 0', values.every((v) => typeof v === 'bigint' && v >= 0n)],
    ['G = Σ net baris', sum(r.lines.map((l) => l.net)) === r.netTotal],
    ['B = Σ bruto baris', sum(r.lines.map((l) => l.gross)) === r.grossTotal],
    [
      'diskon = Σ item + order',
      r.discountTotal === sum(input.lines.map((l) => l.itemDiscount)) + input.orderDiscount,
    ],
    ['G_kena ≤ G', r.taxableNetTotal <= r.netTotal],
    ['Total ≥ G', r.total >= r.netTotal],
    ['PB1 atas SC ≤ r(SC × t)', r.taxOnServiceCharge <= scTaxCap],
    ['PB1 menu + PB1 SC = PB1', r.taxMenu + r.taxOnServiceCharge === r.taxTotal],
    ['G = 0 → SC = 0', r.netTotal !== 0n || r.serviceCharge === 0n],
    ['−kelipatan < pembulatan ≤ 0', cash.rounding <= 0n && cash.rounding > -unit],
    ['ditagih = total + pembulatan', cash.payable === r.total + cash.rounding],
    [
      'tunai ke bawah → kelipatan (atau < kelipatan tetap utuh, BR-04-16)',
      s.cashRoundingMode === 'none' || r.total < unit || cash.payable % unit === 0n,
    ],
    ['total > 0 → payable > 0 (BR-04-16)', r.total === 0n || cash.payable > 0n],
    ['mode none → 0', s.cashRoundingMode === 'down' || cash.rounding === 0n],
    ['non-tunai → 0', nonCash.rounding === 0n && nonCash.payable === r.total],
  ];
  return checks.filter(([, ok]) => !ok).map(([name]) => name);
}

const show = (v: unknown) =>
  JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? x.toString() : x));

describe('pricing.invariants — 2.000 keranjang acak berbenih (AC4)', () => {
  it('nilai bulat, G = Σ net, G_kena ≤ G, Total ≥ G, PB1 atas SC ≤ r(SC × t), −kelipatan < pembulatan ≤ 0', () => {
    const next = rng(20_261_202);
    const failures: string[] = [];
    const seen = { include: 0, orderDiscount: 0, taxOnSc: 0, cashRounded: 0 };
    for (let i = 0; i < 2_000; i++) {
      const input = PricingInputSchema.parse(randomCart(next));
      const failed = violations(input);
      if (failed.length > 0) failures.push(`#${String(i)} ${failed.join(', ')} ${show(input)}`);
      const r = computeOrderTotals(input);
      if (input.settings.priceIncludesTax) seen.include++;
      if (input.orderDiscount > 0n) seen.orderDiscount++;
      if (r.taxOnServiceCharge > 0n) seen.taxOnSc++;
      if (applyCashRounding(r.total, input.settings, 'cash').rounding < 0n) seen.cashRounded++;
    }
    expect(failures).toEqual([]);
    // Generator benar-benar menjangkau cabang penting (bukan keranjang sepele).
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(200);
  });
});
