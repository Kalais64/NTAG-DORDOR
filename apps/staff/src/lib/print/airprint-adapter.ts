import type { ReceiptModel, ReceiptWidth } from '@seduhin/contracts';

import {
  PrinterAdapterError,
  renderReceiptHtml,
  type PrinterAdapter,
  type PrintOptions,
} from './types';

export const AIRPRINT_CONTAINER_ID = 'seduhin-airprint-container';
export const AIRPRINT_STYLE_ID = 'seduhin-airprint-style';

export interface AirPrintAdapterOptions {
  defaultWidth?: ReceiptWidth;
  doc?: Document | null;
  win?: Pick<Window, 'print'> | null;
}

function buildPrintCss(paperWidthMm: 58 | 80): string {
  return [
    `@media screen { #${AIRPRINT_CONTAINER_ID} { display: none; } }`,
    `@media print {`,
    `  @page { size: ${String(paperWidthMm)}mm auto; margin: 0; }`,
    `  body > *:not(#${AIRPRINT_CONTAINER_ID}) { display: none !important; }`,
    `  #${AIRPRINT_CONTAINER_ID} { display: block !important; margin: 0; padding: 2mm; color: #000; background: #fff; }`,
    `  #${AIRPRINT_CONTAINER_ID} .seduhin-receipt-pre { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; line-height: 1.3; white-space: pre; }`,
    `}`,
  ].join('\n');
}

/**
 * Adapter cetak AirPrint untuk iPad Safari (ADR-004 #3, CORE_DEVICE-002 AC5).
 *
 * `printSync(receipt)` bersifat sinkron murni (`void`, ZERO `await` sebelum `window.print()`):
 * menulis konten struk tersanitasi & ter-escape ke kontainer cetak khusus lalu langsung memanggil
 * `window.print()` dalam tumpukan panggilan handler klik agar tidak diblokir Safari (WebKit bug 225559).
 */
export class AirPrintAdapter implements PrinterAdapter {
  readonly kind = 'airprint' as const;
  private readonly defaultWidth: ReceiptWidth;
  private readonly docOverride?: Document | null;
  private readonly winOverride?: Pick<Window, 'print'> | null;

  constructor(options: AirPrintAdapterOptions = {}) {
    this.defaultWidth = options.defaultWidth ?? 32;
    this.docOverride = options.doc;
    this.winOverride = options.win;
  }

  private getDoc(): Document | null {
    if (this.docOverride !== undefined) return this.docOverride;
    return typeof document === 'undefined' ? null : document;
  }

  private getWin(): Pick<Window, 'print'> | null {
    if (this.winOverride !== undefined) return this.winOverride;
    return typeof window === 'undefined' ? null : window;
  }

  isSupported(): boolean {
    const doc = this.getDoc();
    const win = this.getWin();
    return Boolean(doc && win && typeof win.print === 'function');
  }

  ready(): boolean {
    return this.isSupported();
  }

  /**
   * Menyiapkan/memperbarui kontainer `@media print` secara sinkron di DOM sebelum `window.print()`.
   * Dapat juga dipanggil lebih awal sebelum ketukan tombol "Cetak" di iPad.
   */
  prepare(receipt: ReceiptModel, options?: PrintOptions): HTMLElement {
    const doc = this.getDoc();
    if (!doc) {
      throw new PrinterAdapterError(
        'UNSUPPORTED',
        this.kind,
        'Document tidak tersedia untuk cetak AirPrint.',
      );
    }

    const width = options?.width ?? this.defaultWidth;
    const paperWidthMm: 58 | 80 = width === 48 ? 80 : 58;

    let styleEl = doc.getElementById(AIRPRINT_STYLE_ID);
    if (!styleEl) {
      styleEl = doc.createElement('style');
      styleEl.id = AIRPRINT_STYLE_ID;
      doc.head.appendChild(styleEl);
    }
    styleEl.textContent = buildPrintCss(paperWidthMm);

    let container = doc.getElementById(AIRPRINT_CONTAINER_ID);
    if (!container) {
      container = doc.createElement('div');
      container.id = AIRPRINT_CONTAINER_ID;
      container.setAttribute('aria-hidden', 'true');
      doc.body.appendChild(container);
    }
    container.innerHTML = renderReceiptHtml(receipt, width);
    return container;
  }

  /**
   * Menulis struk ke kontainer cetak lalu langsung memanggil `window.print()` secara sinkron
   * tanpa `await`/Promise/microtask sebelumnya (syarat wajib iPad Safari AC5).
   */
  printSync(receipt: ReceiptModel, options?: PrintOptions): void {
    const win = this.getWin();
    if (!this.isSupported() || !win) {
      throw new PrinterAdapterError(
        'UNSUPPORTED',
        this.kind,
        'AirPrint (window.print) tidak didukung pada lingkungan ini.',
      );
    }
    this.prepare(receipt, options);
    win.print();
  }

  /** Pembungkus antarmuka `PrinterAdapter`: tetap memanggil `printSync` secara sinkron terlebih dahulu. */
  print(receipt: ReceiptModel, options?: PrintOptions): Promise<void> {
    try {
      this.printSync(receipt, options);
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** Menghapus kontainer & style cetak sementara dari DOM. */
  cleanup(): void {
    const doc = this.getDoc();
    if (!doc) return;
    doc.getElementById(AIRPRINT_CONTAINER_ID)?.remove();
    doc.getElementById(AIRPRINT_STYLE_ID)?.remove();
  }
}
