import { renderReceiptText, type ReceiptModel, type ReceiptWidth } from '@seduhin/contracts';

export type PrinterAdapterKind = 'airprint' | 'bluetooth' | 'usb';

export type PrintErrorCode =
  'UNSUPPORTED' | 'NOT_CONNECTED' | 'CANCELLED' | 'DEVICE_NOT_FOUND' | 'WRITE_FAILED';

export class PrinterAdapterError extends Error {
  readonly code: PrintErrorCode;
  readonly adapterKind: PrinterAdapterKind;

  constructor(
    code: PrintErrorCode,
    adapterKind: PrinterAdapterKind,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'PrinterAdapterError';
    this.code = code;
    this.adapterKind = adapterKind;
  }
}

export interface PrintOptions {
  width?: ReceiptWidth;
}

/**
 * Antarmuka seragam adapter cetak struk untuk Android Chrome (BLE/USB) dan iPad Safari (AirPrint).
 * Lihat ADR-004 #2 & #3 serta CORE_DEVICE-002.
 */
export interface PrinterAdapter {
  readonly kind: PrinterAdapterKind;
  /** Apakah API perangkat keras/cetak tersedia di browser saat ini. */
  isSupported(): boolean;
  /** Apakah adapter siap mencetak saat ini. */
  ready(): boolean;
  /** Hubungkan ke perangkat printer (dipicu ketukan pengguna bila memerlukan pemilih perangkat). */
  connect?(): Promise<void>;
  /** Putuskan sambungan printer secara bersih. */
  disconnect?(): Promise<void>;
  /** Cetak struk secara asinkron (BLE/USB, atau pembungkus seragam untuk AirPrint). */
  print(receipt: ReceiptModel, options?: PrintOptions): Promise<void>;
  /**
   * Cetak sinkron khusus iPad Safari / AirPrint: wajib dipanggil langsung dari handler klik
   * tanpa `await` sebelumnya agar dialog cetak tidak diblokir WebKit (bug 225559).
   */
  printSync?(receipt: ReceiptModel, options?: PrintOptions): void;
}

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape seluruh karakter khusus HTML (`&<>"'`) untuk mencegah injeksi HTML/XSS di dokumen cetak. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Render struk menjadi fragmen HTML monospasi yang aman:
 * - Teks lebih dulu melewati `renderReceiptText` (sanitasi C0/DEL/C1/LS/PS).
 * - Seluruh karakter HTML (`&<>"'`) di-escape sebelum dimasukkan ke DOM.
 */
export function renderReceiptHtml(receipt: ReceiptModel, width: ReceiptWidth = 32): string {
  const plain = renderReceiptText(receipt, width);
  const paperMm = width === 48 ? 80 : 58;
  return `<div class="seduhin-receipt" data-paper-width="${String(paperMm)}" data-columns="${String(width)}"><pre class="seduhin-receipt-pre">${escapeHtml(plain)}</pre></div>`;
}
