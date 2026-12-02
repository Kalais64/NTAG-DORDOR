import { z } from 'zod';

import { RUPIAH_MAX, RupiahSchema, SignedRupiahSchema } from '../../common/rupiah.js';
import { OutletTaxSettingsSchema } from '../tax-settings.js';
import { lineGross, parseQty, QTY_PATTERN } from './arith.js';
import { PRICING_ERROR as E } from './errors.js';

/** Qty sebagai string desimal (maks 4 digit pecahan) agar tidak lewat float. */
export const QtySchema = z
  .string({ error: E.QTY_INVALID })
  .regex(QTY_PATTERN, { error: E.QTY_INVALID })
  .refine((q) => (parseQty(q) ?? 1n) > 0n, { error: E.QTY_NOT_POSITIVE });

export const PricingLineInputSchema = z
  .strictObject({
    lineNo: z.int({ error: E.LINE_NO_INVALID }).positive({ error: E.LINE_NO_INVALID }),
    /** Harga satuan termasuk Σ opsi modifier (BR-04-3). */
    unitPrice: RupiahSchema,
    qty: QtySchema,
    /** Produk kena PB1 (`catalog.product.taxable`). */
    taxable: z.boolean(),
    itemDiscount: RupiahSchema,
  })
  .superRefine((l, ctx) => {
    const gross = lineGross(l.unitPrice, l.qty);
    if (gross !== null && gross > RUPIAH_MAX) {
      ctx.addIssue({ code: 'custom', message: E.AMOUNT_OUT_OF_RANGE, path: ['qty'] });
    }
    if (gross !== null && l.itemDiscount > gross) {
      ctx.addIssue({
        code: 'custom',
        message: E.ITEM_DISCOUNT_EXCEEDS_GROSS,
        path: ['itemDiscount'],
      });
    }
  });

export const PricingInputSchema = z
  .strictObject({
    lines: z
      .array(PricingLineInputSchema)
      .min(1, { error: E.NO_LINES })
      .superRefine((lines, ctx) => {
        const seen = new Set<number>();
        for (const l of lines) {
          if (seen.has(l.lineNo)) ctx.addIssue({ code: 'custom', message: E.DUPLICATE_LINE_NO });
          seen.add(l.lineNo);
        }
      }),
    orderDiscount: RupiahSchema,
    settings: OutletTaxSettingsSchema,
  })
  .superRefine((input, ctx) => {
    let grossTotal = 0n;
    let net = 0n;
    for (const l of input.lines) {
      const gross = lineGross(l.unitPrice, l.qty);
      if (gross === null) return;
      grossTotal += gross;
      net += gross - l.itemDiscount;
    }
    // Total akhir (dengan SC/PB1) tetap diperiksa di computeOrderTotals.
    if (grossTotal > RUPIAH_MAX) {
      ctx.addIssue({ code: 'custom', message: E.AMOUNT_OUT_OF_RANGE, path: ['lines'] });
    }
    if (input.orderDiscount > net) {
      ctx.addIssue({
        code: 'custom',
        message: E.ORDER_DISCOUNT_EXCEEDS_NET,
        path: ['orderDiscount'],
      });
    }
  });

const PricedLineSchema = z.strictObject({
  lineNo: z.int().positive(),
  gross: RupiahSchema,
  /** Diskon item + porsi alokasi diskon order. */
  discount: RupiahSchema,
  net: RupiahSchema,
});

export const PricingResultSchema = z.strictObject({
  lines: z.array(PricedLineSchema),
  grossTotal: RupiahSchema,
  discountTotal: RupiahSchema,
  netTotal: RupiahSchema,
  taxableNetTotal: RupiahSchema,
  serviceCharge: RupiahSchema,
  /** PB1 atas menu (include: sudah di dalam `netTotal`). */
  taxMenu: RupiahSchema,
  /** PB1 atas bagian SC yang kena PB1. */
  taxOnServiceCharge: RupiahSchema,
  taxTotal: RupiahSchema,
  /** Total nota sebelum pembulatan tunai. */
  total: RupiahSchema,
});

export const TenderKindSchema = z.enum(['cash', 'non_cash']);

export const CashRoundingResultSchema = z.strictObject({
  /** ≤ 0, dicatat terpisah (`rounding_total`). */
  rounding: SignedRupiahSchema.max(0n),
  payable: RupiahSchema,
});

export type PricingLineInput = z.output<typeof PricingLineInputSchema>;
export type PricingInput = z.output<typeof PricingInputSchema>;
export type PricedLine = z.output<typeof PricedLineSchema>;
export type PricingResult = z.output<typeof PricingResultSchema>;
export type TenderKind = z.output<typeof TenderKindSchema>;
export type CashRoundingResult = z.output<typeof CashRoundingResultSchema>;
