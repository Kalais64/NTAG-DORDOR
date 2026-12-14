// @vitest-environment jsdom
import type { ReceiptModel } from '@seduhin/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AIRPRINT_CONTAINER_ID,
  AIRPRINT_STYLE_ID,
  AirPrintAdapter,
  PrinterAdapterError,
  renderReceiptHtml,
} from './index';

function makeReceipt(overrides: Partial<ReceiptModel> = {}): ReceiptModel {
  return {
    outletName: 'KOTA Coffee Senopati',
    header: 'Jl. Senopati No. 12',
    receiptNo: 'SNP-K1-0001',
    issuedAt: '14/12/2026 14:30 WIB',
    cashierName: 'Sari',
    lines: [
      {
        productName: 'Aren Palm Latte',
        variantName: 'Large',
        qty: 1,
        unitPrice: 38_000n,
        lineTotal: 38_000n,
        modifiers: [{ name: 'Oat Milk', priceDelta: 8_000n }],
      },
    ],
    totals: {
      subtotal: 46_000n,
      serviceCharge: 2_300n,
      serviceChargeLabel: '5%',
      tax: 4_830n,
      taxLabel: 'PB1 10%',
      taxMode: 'exclude',
      rounding: -130n,
      total: 53_000n,
    },
    payment: {
      kind: 'cash',
      methodLabel: 'Tunai',
      tendered: 100_000n,
      change: 47_000n,
    },
    footer: 'Terima kasih!',
    ...overrides,
  };
}

describe('AirPrintAdapter [CORE_DEVICE-002 AC5]', () => {
  afterEach(() => {
    new AirPrintAdapter().cleanup();
    vi.restoreAllMocks();
  });

  it('memanggil window.print() secara sinkron di dalam handler klik SEBELUM microtask pertama, setelah kontainer DOM terisi', async () => {
    const timeline: string[] = [];
    let domTextAtPrint = '';

    const printSpy = vi.fn(() => {
      const el = document.getElementById(AIRPRINT_CONTAINER_ID);
      domTextAtPrint = el?.textContent ?? '';
      timeline.push('window.print');
    });

    const adapter = new AirPrintAdapter({ win: { print: printSpy } });
    const button = document.createElement('button');
    document.body.appendChild(button);

    button.addEventListener('click', () => {
      timeline.push('click-start');
      queueMicrotask(() => {
        timeline.push('microtask');
      });
      // Harus sinkron (void) — tidak ada await sebelum window.print()
      adapter.printSync(makeReceipt(), { width: 32 });
      timeline.push('click-end');
    });

    button.click();

    // Tepat setelah click() kembali (sebelum microtask sempat jalan), window.print sudah terpanggil!
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(timeline).toEqual(['click-start', 'window.print', 'click-end']);
    expect(domTextAtPrint).toContain('KOTA Coffee Senopati');
    expect(domTextAtPrint).toContain('SNP-K1-0001');
    expect(domTextAtPrint).toContain('Rp53.000');
    expect(domTextAtPrint).toContain('Rp47.000');

    // Setelah microtask terkuras, urutan membuktikan window.print terjadi sebelum microtask
    await Promise.resolve();
    expect(timeline).toEqual(['click-start', 'window.print', 'click-end', 'microtask']);

    const styleEl = document.getElementById(AIRPRINT_STYLE_ID);
    expect(styleEl?.textContent).toContain('size: 58mm auto');

    button.remove();
  });

  it('memperbarui ukuran @page menjadi 80mm untuk 48 kolom dan meng-escape HTML serta mensanitasi kontrol QA-POS006-01', () => {
    const NUL = String.fromCharCode(0x00);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);

    const printSpy = vi.fn();
    const adapter = new AirPrintAdapter({ win: { print: printSpy } });

    const xssReceipt = makeReceipt({
      outletName: `<script>alert("xss")</script>${ESC}@`,
      customerLabel: `<img src=x onerror=alert(1)>${NUL}${GS}V\x01`,
      footer: `A & B "quoted" 'single'\u2028\u2029`,
    });

    adapter.printSync(xssReceipt, { width: 48 });

    expect(printSpy).toHaveBeenCalledTimes(1);
    const container = document.getElementById(AIRPRINT_CONTAINER_ID);
    expect(container).not.toBeNull();
    // Tidak boleh ada elemen <script> atau <img> yang dieksekusi di DOM
    expect(container?.querySelector('script')).toBeNull();
    expect(container?.querySelector('img')).toBeNull();

    const html = renderReceiptHtml(xssReceipt, 48);
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('&amp;');
    expect(html).toContain('&#39;single&#39;');
    expect(html).not.toContain(ESC);
    expect(html).not.toContain(GS);
    expect(html).not.toContain(NUL);

    const styleEl = document.getElementById(AIRPRINT_STYLE_ID);
    expect(styleEl?.textContent).toContain('size: 80mm auto');
  });

  it('melempar PrinterAdapterError(UNSUPPORTED) dengan bersih bila window.print tidak tersedia', () => {
    const adapter = new AirPrintAdapter({ win: null });
    expect(adapter.isSupported()).toBe(false);
    expect(adapter.ready()).toBe(false);

    expect(() => {
      adapter.printSync(makeReceipt());
    }).toThrow(PrinterAdapterError);

    let caught: unknown;
    try {
      adapter.printSync(makeReceipt());
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PrinterAdapterError);
    expect(caught).toMatchObject({
      code: 'UNSUPPORTED',
      adapterKind: 'airprint',
    });
  });
});
