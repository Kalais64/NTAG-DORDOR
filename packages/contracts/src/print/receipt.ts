import { z } from 'zod';

import { type Rupiah, RupiahSchema, SignedRupiahSchema } from '../common/rupiah.js';
import { UNICODE_LINE_BREAK } from '../iam/outlet.js';
import { sanitizeEscPosText, toEscPosAscii } from './sanitize.js';

export const ReceiptWidthSchema = z.union([z.literal(32), z.literal(48)]);
export type ReceiptWidth = z.output<typeof ReceiptWidthSchema>;

export const ReceiptModifierSchema = z.object({
  name: z.string().min(1),
  /** Selisih harga modifier per unit (opsional, 0n bila tanpa tambahan biaya). */
  priceDelta: SignedRupiahSchema.optional(),
});
export type ReceiptModifier = z.output<typeof ReceiptModifierSchema>;

export const ReceiptLineSchema = z.object({
  productName: z.string().min(1),
  variantName: z.string().min(1).optional(),
  qty: z.int().positive(),
  /** Harga satuan dalam Rupiah utuh (`bigint`). */
  unitPrice: RupiahSchema,
  /** Total baris dalam Rupiah utuh (`bigint`). */
  lineTotal: RupiahSchema,
  /** Diskon baris (opsional, ditampilkan bila > 0n). */
  discount: RupiahSchema.optional(),
  /** Modifier terpilih pada item (opsional). */
  modifiers: z.array(ReceiptModifierSchema).optional(),
  /** Catatan item (opsional). */
  note: z.string().min(1).optional(),
});
export type ReceiptLine = z.output<typeof ReceiptLineSchema>;

export const ReceiptTaxModeSchema = z.enum(['exclude', 'include']);
export type ReceiptTaxMode = z.output<typeof ReceiptTaxModeSchema>;

export const ReceiptTotalsSchema = z.object({
  subtotal: RupiahSchema,
  discount: RupiahSchema.optional(),
  serviceCharge: RupiahSchema.optional(),
  /** Keterangan tambahan service charge (mis. `"5%"`). */
  serviceChargeLabel: z.string().min(1).optional(),
  tax: RupiahSchema.optional(),
  /** Label pajak (bawaan `"PB1"`, mis. `"PB1 10%"`). */
  taxLabel: z.string().min(1).optional(),
  taxMode: ReceiptTaxModeSchema.optional(),
  /** Pembulatan tunai (bertanda, umumnya ≤ 0n; ditampilkan bila ≠ 0n). */
  rounding: SignedRupiahSchema.optional(),
  total: RupiahSchema,
});
export type ReceiptTotals = z.output<typeof ReceiptTotalsSchema>;

export const ReceiptPaymentSchema = z.object({
  /** `'cash'` membuka laci uang saat non-reprint; `'non_cash'` tidak pernah membuka laci. */
  kind: z.enum(['cash', 'non_cash']),
  /** Label metode bayar untuk dicetak (mis. `"Tunai"`, `"QRIS"`). */
  methodLabel: z.string().min(1),
  /** Nominal diterima (wajib untuk tunai agar tercetak; opsional untuk non-tunai). */
  tendered: RupiahSchema.optional(),
  /** Kembalian (ditampilkan bila diisi). */
  change: RupiahSchema.optional(),
  /** Nomor referensi pembayaran non-tunai (opsional). */
  reference: z.string().min(1).optional(),
});
export type ReceiptPayment = z.output<typeof ReceiptPaymentSchema>;

export const ReceiptModelSchema = z.object({
  outletName: z.string().min(1),
  npwpd: z.string().min(1).nullable().optional(),
  /** Kepala struk (boleh multi-baris, dipisah pemisah baris Unicode). */
  header: z.string().nullable().optional(),
  receiptNo: z.string().min(1),
  /** Waktu transaksi yang sudah diformat di zona outlet oleh pemanggil (murni tanpa `Date`/`Intl`). */
  issuedAt: z.string().min(1),
  cashierName: z.string().min(1),
  serviceType: z.enum(['dine_in', 'take_away']).optional(),
  customerLabel: z.string().min(1).nullable().optional(),
  lines: z.array(ReceiptLineSchema).min(1),
  totals: ReceiptTotalsSchema,
  payment: ReceiptPaymentSchema,
  /** Kaki struk (boleh multi-baris, dipisah pemisah baris Unicode). */
  footer: z.string().nullable().optional(),
  /** Penanda transaksi offline (`*offline*`). */
  isOffline: z.boolean().optional(),
  /** Penanda cetak ulang (`*** CETAK ULANG ***`); mencegah op buka laci (`drawer`). */
  isReprint: z.boolean().optional(),
});
export type ReceiptModel = z.output<typeof ReceiptModelSchema>;

export type PrintTextAlign = 'left' | 'center' | 'right';
export type PrintTextSize = 'normal' | 'tall';

export type PrintOp =
  | { type: 'text'; text: string; align: PrintTextAlign; bold?: boolean; size?: PrintTextSize }
  | { type: 'row'; left: string; right: string; bold?: boolean }
  | { type: 'rule'; char: '-' | '=' }
  | { type: 'feed'; lines: number }
  | { type: 'cut' }
  | { type: 'drawer' };

export interface PrintDoc {
  version: 1;
  width: ReceiptWidth;
  ops: PrintOp[];
}

/**
 * Format Rupiah utuh (`bigint`) secara deterministik tanpa `Intl` dan tanpa `float`:
 * `80500n` → `"Rp80.500"`, `-350n` → `"-Rp350"`.
 */
export function formatReceiptRupiah(value: Rupiah): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString();
  let grouped = '';
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) grouped += '.';
    grouped += digits.charAt(i);
  }
  return negative ? `-Rp${grouped}` : `Rp${grouped}`;
}

function wrapText(text: string, width: number): string[] {
  if (text.length === 0) return [''];
  if (text.length <= width) return [text];

  const out: string[] = [];
  let remaining = text;
  while (remaining.length > width) {
    const slice = remaining.slice(0, width);
    const lastSpace = slice.lastIndexOf(' ');
    if (lastSpace > 0) {
      out.push(remaining.slice(0, lastSpace));
      remaining = remaining.slice(lastSpace + 1);
    } else {
      out.push(slice);
      remaining = remaining.slice(width);
    }
  }
  if (remaining.length > 0) out.push(remaining);
  return out;
}

function alignLine(line: string, align: PrintTextAlign, width: number): string {
  if (align === 'left') return line;
  const pad = Math.max(0, width - line.length);
  if (align === 'right') return `${' '.repeat(pad)}${line}`;
  return `${' '.repeat(Math.floor(pad / 2))}${line}`;
}

function formatRowLines(left: string, right: string, width: number): string[] {
  if (left.length + 1 + right.length <= width) {
    return [`${left}${' '.repeat(width - left.length - right.length)}${right}`];
  }
  const wrapped = wrapText(left, width);
  const last = wrapped[wrapped.length - 1] ?? '';
  if (last.length + 1 + right.length <= width) {
    wrapped[wrapped.length - 1] =
      `${last}${' '.repeat(width - last.length - right.length)}${right}`;
    return wrapped;
  }
  const clippedRight = right.length > width ? right.slice(0, width) : right;
  const pad = Math.max(0, width - clippedRight.length);
  wrapped.push(`${' '.repeat(pad)}${clippedRight}`);
  return wrapped;
}

function splitMultiLine(raw: string | null | undefined, sanitize: (v: string) => string): string[] {
  if (!raw || raw.length === 0) return [];
  return raw
    .split(UNICODE_LINE_BREAK)
    .map((line) => sanitize(line).trim())
    .filter((line) => line.length > 0);
}

/**
 * Bangun dokumen cetak terstruktur (`PrintDoc` v1) dari model struk.
 * Seluruh bidang teks dilewatkan melalui `sanitize` (bawaan `sanitizeEscPosText`).
 */
export function buildReceiptDoc(
  receipt: ReceiptModel,
  width: ReceiptWidth,
  sanitize: (value: string) => string = sanitizeEscPosText,
): PrintDoc {
  const clean = (v: string) => sanitize(v).trim();
  const ops: PrintOp[] = [];

  if (receipt.isReprint) {
    ops.push({ type: 'text', text: '*** CETAK ULANG ***', align: 'center', bold: true });
  }

  ops.push({
    type: 'text',
    text: clean(receipt.outletName),
    align: 'center',
    bold: true,
    size: 'tall',
  });

  const npwpd = receipt.npwpd ? clean(receipt.npwpd) : '';
  if (npwpd.length > 0) {
    ops.push({ type: 'text', text: `NPWPD: ${npwpd}`, align: 'center' });
  }

  for (const line of splitMultiLine(receipt.header, sanitize)) {
    ops.push({ type: 'text', text: line, align: 'center' });
  }

  ops.push({ type: 'rule', char: '-' });
  ops.push({ type: 'row', left: 'Nota', right: clean(receipt.receiptNo) });
  ops.push({ type: 'row', left: 'Waktu', right: clean(receipt.issuedAt) });
  ops.push({ type: 'row', left: 'Kasir', right: clean(receipt.cashierName) });

  if (receipt.serviceType !== undefined) {
    ops.push({
      type: 'row',
      left: 'Layanan',
      right: receipt.serviceType === 'dine_in' ? 'Dine In' : 'Take Away',
    });
  }

  const customerLabel = receipt.customerLabel ? clean(receipt.customerLabel) : '';
  if (customerLabel.length > 0) {
    ops.push({ type: 'row', left: 'Pelanggan', right: customerLabel });
  }

  if (receipt.isOffline) {
    ops.push({ type: 'text', text: '*offline*', align: 'center', bold: true });
  }

  ops.push({ type: 'rule', char: '-' });

  for (const line of receipt.lines) {
    const product = clean(line.productName);
    const variant = line.variantName ? clean(line.variantName) : '';
    const title = variant.length > 0 ? `${product} (${variant})` : product;
    ops.push({ type: 'text', text: title, align: 'left' });
    ops.push({
      type: 'row',
      left: `  ${String(line.qty)}x ${formatReceiptRupiah(line.unitPrice)}`,
      right: formatReceiptRupiah(line.lineTotal),
    });

    if (line.modifiers) {
      for (const mod of line.modifiers) {
        const modName = clean(mod.name);
        if (modName.length === 0) continue;
        if (mod.priceDelta !== undefined && mod.priceDelta !== 0n) {
          const deltaText =
            mod.priceDelta > 0n
              ? `+${formatReceiptRupiah(mod.priceDelta)}`
              : formatReceiptRupiah(mod.priceDelta);
          ops.push({ type: 'row', left: `  + ${modName}`, right: deltaText });
        } else {
          ops.push({ type: 'text', text: `  + ${modName}`, align: 'left' });
        }
      }
    }

    if (line.discount !== undefined && line.discount > 0n) {
      ops.push({
        type: 'row',
        left: '  Diskon',
        right: formatReceiptRupiah(-line.discount),
      });
    }

    const note = line.note ? clean(line.note) : '';
    if (note.length > 0) {
      ops.push({ type: 'text', text: `  Catatan: ${note}`, align: 'left' });
    }
  }

  ops.push({ type: 'rule', char: '-' });

  const { totals } = receipt;
  ops.push({ type: 'row', left: 'Subtotal', right: formatReceiptRupiah(totals.subtotal) });

  if (totals.discount !== undefined && totals.discount > 0n) {
    ops.push({ type: 'row', left: 'Diskon', right: formatReceiptRupiah(-totals.discount) });
  }

  if (totals.serviceCharge !== undefined && totals.serviceCharge > 0n) {
    const scSuffix = totals.serviceChargeLabel ? clean(totals.serviceChargeLabel) : '';
    const scLabel = scSuffix.length > 0 ? `Service Charge ${scSuffix}` : 'Service Charge';
    ops.push({ type: 'row', left: scLabel, right: formatReceiptRupiah(totals.serviceCharge) });
  }

  if (totals.tax !== undefined && totals.tax > 0n) {
    const rawTaxLabel = totals.taxLabel ? clean(totals.taxLabel) : '';
    const baseTaxLabel = rawTaxLabel.length > 0 ? rawTaxLabel : 'PB1';
    const taxLabel = totals.taxMode === 'include' ? `${baseTaxLabel} (termasuk)` : baseTaxLabel;
    ops.push({ type: 'row', left: taxLabel, right: formatReceiptRupiah(totals.tax) });
  }

  if (totals.rounding !== undefined && totals.rounding !== 0n) {
    ops.push({ type: 'row', left: 'Pembulatan', right: formatReceiptRupiah(totals.rounding) });
  }

  ops.push({ type: 'rule', char: '=' });
  ops.push({
    type: 'row',
    left: 'TOTAL',
    right: formatReceiptRupiah(totals.total),
    bold: true,
  });
  ops.push({ type: 'rule', char: '-' });

  const { payment } = receipt;
  const methodLabel = clean(payment.methodLabel);
  if (payment.tendered !== undefined) {
    ops.push({
      type: 'row',
      left: methodLabel,
      right: formatReceiptRupiah(payment.tendered),
    });
  } else {
    ops.push({ type: 'row', left: 'Bayar', right: methodLabel });
  }

  if (payment.change !== undefined) {
    ops.push({ type: 'row', left: 'Kembalian', right: formatReceiptRupiah(payment.change) });
  }

  const ref = payment.reference ? clean(payment.reference) : '';
  if (ref.length > 0) {
    ops.push({ type: 'row', left: 'Ref', right: ref });
  }

  const footerLines = splitMultiLine(receipt.footer, sanitize);
  if (footerLines.length > 0) {
    ops.push({ type: 'rule', char: '-' });
    for (const line of footerLines) {
      ops.push({ type: 'text', text: line, align: 'center' });
    }
  }

  ops.push({ type: 'feed', lines: 3 });
  ops.push({ type: 'cut' });

  // Op buka laci HANYA untuk pembayaran tunai non-reprint (ADR-004 #8, CORE_DEVICE-002).
  if (payment.kind === 'cash' && !receipt.isReprint) {
    ops.push({ type: 'drawer' });
  }

  return { version: 1, width, ops };
}

/**
 * Render struk sebagai teks polos monospasi (lebar 32 kolom untuk 58 mm, atau 48 kolom untuk 80 mm).
 * Murni, deterministik, tanpa `Date`/`Intl`/I/O, dan membersihkan seluruh karakter kontrol berbahaya.
 */
export function renderReceiptText(receipt: ReceiptModel, width: ReceiptWidth): string {
  const doc = buildReceiptDoc(receipt, width, sanitizeEscPosText);
  const out: string[] = [];

  for (const op of doc.ops) {
    switch (op.type) {
      case 'text':
        for (const wrapped of wrapText(op.text, width)) {
          out.push(alignLine(wrapped, op.align, width));
        }
        break;
      case 'row':
        out.push(...formatRowLines(op.left, op.right, width));
        break;
      case 'rule':
        out.push(op.char.repeat(width));
        break;
      case 'feed':
      case 'cut':
      case 'drawer':
        break;
    }
  }

  return out.join('\n');
}

// Subset perintah ESC/POS ADR-004 #1: ESC @, ESC a, ESC E, GS !, GS V, ESC p.
const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const CMD_INIT = [ESC, 0x40] as const;
const CMD_ALIGN: Readonly<Record<PrintTextAlign, readonly number[]>> = {
  left: [ESC, 0x61, 0x00],
  center: [ESC, 0x61, 0x01],
  right: [ESC, 0x61, 0x02],
};
const CMD_BOLD_ON = [ESC, 0x45, 0x01] as const;
const CMD_BOLD_OFF = [ESC, 0x45, 0x00] as const;
const CMD_SIZE_NORMAL = [GS, 0x21, 0x00] as const;
const CMD_SIZE_TALL = [GS, 0x21, 0x01] as const;
const CMD_PARTIAL_CUT = [GS, 0x56, 0x01] as const;
const CMD_DRAWER_KICK = [ESC, 0x70, 0x00, 0x19, 0xfa] as const;

function pushAsciiLine(buf: number[], text: string): void {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Jaga ketat hanya printable ASCII 0x20..0x7E.
    if (code >= 0x20 && code <= 0x7e) {
      buf.push(code);
    }
  }
  buf.push(LF);
}

/**
 * Render struk menjadi stream byte ESC/POS (`Uint8Array`) yang aman:
 * - Seluruh teks dilewatkan melalui `toEscPosAscii` (sanitasi C0/DEL/C1/LS/PS + transliterasi ASCII).
 * - Hanya perintah ESC/POS resmi (`ESC @`, `ESC a`, `ESC E`, `GS !`, `GS V`, `ESC p`) yang dipancarkan.
 * - Perintah buka laci (`ESC p`) hanya dipancarkan untuk pembayaran tunai non-reprint.
 */
export function renderReceiptEscPos(receipt: ReceiptModel, width: ReceiptWidth): Uint8Array {
  const doc = buildReceiptDoc(receipt, width, toEscPosAscii);
  const bytes: number[] = [...CMD_INIT];
  let currentAlign: PrintTextAlign = 'left';
  let currentBold = false;
  let currentSize: PrintTextSize = 'normal';

  const setAlign = (align: PrintTextAlign) => {
    if (currentAlign !== align) {
      bytes.push(...CMD_ALIGN[align]);
      currentAlign = align;
    }
  };
  const setBold = (bold: boolean) => {
    if (currentBold !== bold) {
      bytes.push(...(bold ? CMD_BOLD_ON : CMD_BOLD_OFF));
      currentBold = bold;
    }
  };
  const setSize = (size: PrintTextSize) => {
    if (currentSize !== size) {
      bytes.push(...(size === 'tall' ? CMD_SIZE_TALL : CMD_SIZE_NORMAL));
      currentSize = size;
    }
  };

  for (const op of doc.ops) {
    switch (op.type) {
      case 'text': {
        setAlign(op.align);
        setBold(Boolean(op.bold));
        setSize(op.size ?? 'normal');
        for (const wrapped of wrapText(op.text, width)) {
          pushAsciiLine(bytes, wrapped);
        }
        break;
      }
      case 'row': {
        setAlign('left');
        setBold(Boolean(op.bold));
        setSize('normal');
        for (const line of formatRowLines(op.left, op.right, width)) {
          pushAsciiLine(bytes, line);
        }
        break;
      }
      case 'rule': {
        setAlign('left');
        setBold(false);
        setSize('normal');
        pushAsciiLine(bytes, op.char.repeat(width));
        break;
      }
      case 'feed': {
        setAlign('left');
        setBold(false);
        setSize('normal');
        for (let i = 0; i < op.lines; i++) bytes.push(LF);
        break;
      }
      case 'cut': {
        setAlign('left');
        setBold(false);
        setSize('normal');
        bytes.push(...CMD_PARTIAL_CUT);
        break;
      }
      case 'drawer': {
        bytes.push(...CMD_DRAWER_KICK);
        break;
      }
    }
  }

  return new Uint8Array(bytes);
}
