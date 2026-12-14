import { describe, expect, it } from 'vitest';

import {
  buildReceiptDoc,
  formatReceiptRupiah,
  ReceiptLineSchema,
  type ReceiptModel,
  ReceiptModelSchema,
  renderReceiptEscPos,
  renderReceiptText,
} from './receipt.js';

interface DecodedEscPos {
  tokens: string[];
  textLines: string[];
  cutCount: number;
  drawerCount: number;
  unknownBytes: number[];
}

/**
 * Dekoder ESC/POS ketat untuk pengujian (ADR-004): hanya menerima subset perintah resmi
 * (`ESC @`, `ESC a`, `ESC E`, `GS !`, `GS V`, `ESC p`), `LF`, dan ASCII cetak `0x20..0x7E`.
 * Byte kontrol tak sah apa pun dicatat ke `unknownBytes`.
 */
function decodeEscPos(bytes: Uint8Array): DecodedEscPos {
  const tokens: string[] = [];
  const textLines: string[] = [];
  const unknownBytes: number[] = [];
  let cutCount = 0;
  let drawerCount = 0;
  let lineBuf = '';

  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    if (b === undefined) break;

    if (b === 0x1b) {
      const next = bytes[i + 1];
      if (next === 0x40) {
        tokens.push('[INIT]');
        i += 2;
        continue;
      }
      if (next === 0x61 && i + 2 < bytes.length) {
        tokens.push(`[ALIGN:${String(bytes[i + 2])}]`);
        i += 3;
        continue;
      }
      if (next === 0x45 && i + 2 < bytes.length) {
        tokens.push(`[BOLD:${String(bytes[i + 2])}]`);
        i += 3;
        continue;
      }
      if (next === 0x70 && i + 4 < bytes.length) {
        drawerCount++;
        tokens.push('[DRAWER]');
        i += 5;
        continue;
      }
      unknownBytes.push(b);
      i += 1;
      continue;
    }

    if (b === 0x1d) {
      const next = bytes[i + 1];
      if (next === 0x21 && i + 2 < bytes.length) {
        tokens.push(`[SIZE:${String(bytes[i + 2])}]`);
        i += 3;
        continue;
      }
      if (next === 0x56 && i + 2 < bytes.length) {
        cutCount++;
        tokens.push('[CUT]');
        i += 3;
        continue;
      }
      unknownBytes.push(b);
      i += 1;
      continue;
    }

    if (b === 0x0a) {
      textLines.push(lineBuf);
      lineBuf = '';
      i += 1;
      continue;
    }

    if (b >= 0x20 && b <= 0x7e) {
      lineBuf += String.fromCharCode(b);
      i += 1;
      continue;
    }

    unknownBytes.push(b);
    i += 1;
  }

  if (lineBuf.length > 0) textLines.push(lineBuf);
  return { tokens, textLines, cutCount, drawerCount, unknownBytes };
}

function sampleCashReceipt(overrides: Partial<ReceiptModel> = {}): ReceiptModel {
  return {
    outletName: 'KOTA Coffee Senopati',
    npwpd: 'P1.01.0012345.01',
    header: 'Jl. Senopati No. 12\nJakarta Selatan',
    receiptNo: 'SNP-K1-0001',
    issuedAt: '14/12/2026 14:30 WIB',
    cashierName: 'Sari',
    serviceType: 'dine_in',
    customerLabel: 'Meja 4',
    lines: [
      {
        productName: 'Aren Palm Latte',
        variantName: 'Large',
        qty: 1,
        unitPrice: 38_000n,
        lineTotal: 38_000n,
        modifiers: [
          { name: 'Oat Milk', priceDelta: 8_000n },
          { name: 'Less Ice', priceDelta: 0n },
        ],
        note: 'Tanpa gula tambahan',
      },
      {
        productName: 'Americano',
        variantName: 'Medium',
        qty: 1,
        unitPrice: 32_000n,
        lineTotal: 32_000n,
        discount: 2_000n,
      },
    ],
    totals: {
      subtotal: 70_000n,
      discount: 2_000n,
      serviceCharge: 3_500n,
      serviceChargeLabel: '5%',
      tax: 7_350n,
      taxLabel: 'PB1 10%',
      taxMode: 'exclude',
      rounding: -350n,
      total: 80_500n,
    },
    payment: {
      kind: 'cash',
      methodLabel: 'Tunai',
      tendered: 100_000n,
      change: 19_500n,
    },
    footer: 'Terima kasih!\nWiFi: KOTACoffee',
    ...overrides,
  };
}

describe('formatReceiptRupiah', () => {
  it('memformat bigint Rupiah utuh secara deterministik tanpa Intl atau float', () => {
    expect(formatReceiptRupiah(0n)).toBe('Rp0');
    expect(formatReceiptRupiah(500n)).toBe('Rp500');
    expect(formatReceiptRupiah(3_500n)).toBe('Rp3.500');
    expect(formatReceiptRupiah(80_500n)).toBe('Rp80.500');
    expect(formatReceiptRupiah(999_999_999_999n)).toBe('Rp999.999.999.999');
    expect(formatReceiptRupiah(-350n)).toBe('-Rp350');
    expect(formatReceiptRupiah(-1_250_000n)).toBe('-Rp1.250.000');
  });
});

describe('ReceiptModelSchema & ReceiptLineSchema', () => {
  it('menerima model struk valid ber-bigint Rupiah dan menolak float / qty tak valid', () => {
    const valid = sampleCashReceipt();
    expect(ReceiptModelSchema.parse(valid).receiptNo).toBe('SNP-K1-0001');

    // Angka JS/float pada uang wajib ditolak (aturan Rupiah bigint)
    expect(
      ReceiptLineSchema.safeParse({
        productName: 'Latte',
        qty: 1,
        unitPrice: 32000,
        lineTotal: 32000,
      }).success,
    ).toBe(false);

    expect(
      ReceiptLineSchema.safeParse({
        productName: 'Latte',
        qty: 0,
        unitPrice: 32_000n,
        lineTotal: 0n,
      }).success,
    ).toBe(false);

    expect(
      ReceiptModelSchema.safeParse({
        ...valid,
        lines: [],
      }).success,
    ).toBe(false);
  });
});

describe('renderReceiptText (32 & 48 kolom)', () => {
  it.each([32, 48] as const)(
    'merender struk lengkap dengan lebar %i kolom tanpa melebihi batas kolom',
    (width) => {
      const text = renderReceiptText(sampleCashReceipt(), width);
      const lines = text.split('\n');

      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(width);
      }

      expect(text).toContain('KOTA Coffee Senopati');
      expect(text).toContain('NPWPD: P1.01.0012345.01');
      expect(text).toContain('Jl. Senopati No. 12');
      expect(text).toContain('Jakarta Selatan');
      expect(text).toContain('SNP-K1-0001');
      expect(text).toContain('14/12/2026 14:30 WIB');
      expect(text).toContain('Sari');
      expect(text).toContain('Dine In');
      expect(text).toContain('Meja 4');
      expect(text).toContain('Aren Palm Latte (Large)');
      expect(text).toContain('1x Rp38.000');
      expect(text).toContain('+ Oat Milk');
      expect(text).toContain('+Rp8.000');
      expect(text).toContain('+ Less Ice');
      expect(text).toContain('Catatan: Tanpa gula tambahan');
      expect(text).toContain('Subtotal');
      expect(text).toContain('Rp70.000');
      expect(text).toContain('Service Charge 5%');
      expect(text).toContain('Rp3.500');
      expect(text).toContain('PB1 10%');
      expect(text).toContain('Rp7.350');
      expect(text).toContain('Pembulatan');
      expect(text).toContain('-Rp350');
      expect(text).toContain('TOTAL');
      expect(text).toContain('Rp80.500');
      expect(text).toContain('Tunai');
      expect(text).toContain('Rp100.000');
      expect(text).toContain('Kembalian');
      expect(text).toContain('Rp19.500');
      expect(text).toContain('Terima kasih!');
      expect(text).toContain('WiFi: KOTACoffee');
    },
  );

  it('menampilkan penanda tax include, *offline*, *** CETAK ULANG ***, dan pembayaran non-tunai', () => {
    const text = renderReceiptText(
      sampleCashReceipt({
        isOffline: true,
        isReprint: true,
        serviceType: 'take_away',
        totals: {
          subtotal: 89_000n,
          tax: 8_091n,
          taxLabel: 'PB1 10%',
          taxMode: 'include',
          total: 89_000n,
        },
        payment: {
          kind: 'non_cash',
          methodLabel: 'QRIS',
          tendered: 89_000n,
          reference: 'QR-998877',
        },
      }),
      32,
    );

    expect(text).toContain('*** CETAK ULANG ***');
    expect(text).toContain('*offline*');
    expect(text).toContain('Take Away');
    expect(text).toContain('PB1 10% (termasuk)');
    expect(text).toContain('Rp8.091');
    expect(text).toContain('QRIS');
    expect(text).toContain('QR-998877');
    expect(text).not.toContain('Kembalian');
  });

  it('membungkus nama produk & label panjang tanpa melampaui 32 kolom', () => {
    const text = renderReceiptText(
      sampleCashReceipt({
        outletName: 'Kedai Kopi Nusantara Sangat Panjang Sekali Namanya',
        lines: [
          {
            productName: 'Signature Caramel Macchiato Extra Espresso Shot',
            variantName: 'Extra Large',
            qty: 12,
            unitPrice: 45_000n,
            lineTotal: 540_000n,
          },
        ],
      }),
      32,
    );

    for (const line of text.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
    expect(text).toContain('Rp540.000');
  });
});

describe('renderReceiptEscPos & buildReceiptDoc', () => {
  it('memancarkan subset ESC/POS resmi + op drawer HANYA untuk tunai non-reprint', () => {
    const cashBytes = renderReceiptEscPos(sampleCashReceipt(), 32);
    const cashDecoded = decodeEscPos(cashBytes);

    expect(cashDecoded.unknownBytes).toEqual([]);
    expect(cashDecoded.tokens[0]).toBe('[INIT]');
    expect(cashDecoded.cutCount).toBe(1);
    expect(cashDecoded.drawerCount).toBe(1);
    expect(cashDecoded.textLines.join('\n')).toContain('KOTA Coffee Senopati');
    expect(cashDecoded.textLines.join('\n')).toContain('Rp80.500');

    // Cetak ulang tunai: TIDAK boleh membuka laci
    const reprintBytes = renderReceiptEscPos(sampleCashReceipt({ isReprint: true }), 48);
    const reprintDecoded = decodeEscPos(reprintBytes);
    expect(reprintDecoded.unknownBytes).toEqual([]);
    expect(reprintDecoded.cutCount).toBe(1);
    expect(reprintDecoded.drawerCount).toBe(0);
    expect(reprintDecoded.textLines.join('\n')).toContain('*** CETAK ULANG ***');

    // Non-tunai (QRIS): TIDAK boleh membuka laci
    const qrisBytes = renderReceiptEscPos(
      sampleCashReceipt({
        payment: { kind: 'non_cash', methodLabel: 'QRIS', tendered: 80_500n },
      }),
      32,
    );
    const qrisDecoded = decodeEscPos(qrisBytes);
    expect(qrisDecoded.unknownBytes).toEqual([]);
    expect(qrisDecoded.cutCount).toBe(1);
    expect(qrisDecoded.drawerCount).toBe(0);

    const doc = buildReceiptDoc(sampleCashReceipt(), 32);
    expect(doc.version).toBe(1);
    expect(doc.ops.some((op) => op.type === 'drawer')).toBe(true);
  });

  it('AC1 QA-POS006-01: injeksi NUL/ESC/GS/DEL/C1/LS/PS pada setiap field menghasilkan 0 byte kontrol tak sah', () => {
    const NUL = String.fromCharCode(0x00);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);
    const poison = `${NUL}${ESC}p\x01\x19\xfa${GS}V\x01${ESC}@${DEL}\u009b\u2028\u2029`;

    const malicious = sampleCashReceipt({
      outletName: `Kafe${poison}Utama`,
      npwpd: `NPWPD${poison}123`,
      header: `Header${poison}Satu\nHeader2`,
      receiptNo: `SNP${poison}0001`,
      issuedAt: `14/12/2026${poison}`,
      cashierName: `Sari${poison}`,
      customerLabel: `Budi${poison}`,
      lines: [
        {
          productName: `Latte${poison}Café`,
          variantName: `Large${poison}`,
          qty: 1,
          unitPrice: 38_000n,
          lineTotal: 38_000n,
          modifiers: [{ name: `Oat${poison}Milk`, priceDelta: 5_000n }],
          note: `Panas${poison}`,
        },
      ],
      totals: {
        subtotal: 38_000n,
        serviceCharge: 1_900n,
        serviceChargeLabel: `5%${poison}`,
        tax: 3_990n,
        taxLabel: `PB1${poison}`,
        total: 43_890n,
      },
      payment: {
        kind: 'non_cash',
        methodLabel: `QRIS${poison}`,
        tendered: 43_890n,
        reference: `REF${poison}99`,
      },
      footer: `Terima${poison}Kasih`,
    });

    const bytes = renderReceiptEscPos(malicious, 32);
    const decoded = decodeEscPos(bytes);

    expect(decoded.unknownBytes).toEqual([]);
    expect(decoded.drawerCount).toBe(0);
    expect(decoded.cutCount).toBe(1);
    expect(decoded.textLines.join('\n')).toContain('Cafe');

    // Pastikan tidak ada urutan injeksi `ESC p` (drawer kick) di seluruh byte stream
    for (let i = 0; i < bytes.length - 1; i++) {
      expect(bytes[i] === 0x1b && bytes[i + 1] === 0x70).toBe(false);
    }

    // Pastikan renderReceiptText juga bersih dari kontrol berbahaya (selain LF antar baris)
    const plain = renderReceiptText(malicious, 32);
    for (let i = 0; i < plain.length; i++) {
      const code = plain.charCodeAt(i);
      const isForbidden =
        (code <= 0x1f && code !== 0x0a) ||
        (code >= 0x7f && code <= 0x9f) ||
        code === 0x2028 ||
        code === 0x2029;
      expect(isForbidden).toBe(false);
    }
  });
});
