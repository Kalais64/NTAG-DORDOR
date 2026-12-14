import { renderReceiptEscPos, type ReceiptModel, type ReceiptWidth } from '@seduhin/contracts';

import { PrinterAdapterError, type PrinterAdapter, type PrintOptions } from './types';

/** USB Printer Device Class (`0x07`). */
export const USB_PRINTER_CLASS_CODE = 7;

export interface UsbEndpointLike {
  endpointNumber: number;
  direction: 'in' | 'out';
  type: 'bulk' | 'interrupt' | 'isochronous';
}

export interface UsbAlternateInterfaceLike {
  alternateSetting: number;
  interfaceClass?: number;
  endpoints: readonly UsbEndpointLike[];
}

export interface UsbInterfaceLike {
  interfaceNumber: number;
  alternates: readonly UsbAlternateInterfaceLike[];
}

export interface UsbConfigurationLike {
  configurationValue: number;
  interfaces: readonly UsbInterfaceLike[];
}

export interface UsbTransferResultLike {
  status: 'ok' | 'stall' | 'babble';
  bytesWritten: number;
}

export interface UsbDeviceLike {
  opened: boolean;
  vendorId?: number;
  productId?: number;
  productName?: string;
  configuration?: UsbConfigurationLike | null;
  configurations?: readonly UsbConfigurationLike[];
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface?(interfaceNumber: number): Promise<void>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<UsbTransferResultLike>;
}

export interface UsbLike {
  getDevices(): Promise<UsbDeviceLike[]>;
  requestDevice(options: { filters: { classCode?: number }[] }): Promise<UsbDeviceLike>;
}

export interface UsbPrinterAdapterOptions {
  usb?: UsbLike | null;
  defaultWidth?: ReceiptWidth;
}

interface BulkOutTarget {
  interfaceNumber: number;
  endpointNumber: number;
}

function findBulkOutTarget(config: UsbConfigurationLike | null | undefined): BulkOutTarget | null {
  if (!config) return null;

  let fallback: BulkOutTarget | null = null;
  for (const iface of config.interfaces) {
    for (const alt of iface.alternates) {
      const bulkOut = alt.endpoints.find((ep) => ep.direction === 'out' && ep.type === 'bulk');
      if (!bulkOut) continue;
      const target: BulkOutTarget = {
        interfaceNumber: iface.interfaceNumber,
        endpointNumber: bulkOut.endpointNumber,
      };
      if (alt.interfaceClass === USB_PRINTER_CLASS_CODE) return target;
      fallback ??= target;
    }
  }
  return fallback;
}

function isAbortOrCancel(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'NotFoundError' || error.name === 'AbortError';
}

/**
 * Adapter printer termal WebUSB (OTG) untuk Android Chrome (ADR-004 #2).
 * Mendukung sambung ulang otomatis via `navigator.usb.getDevices()` tanpa ketukan ulang bila izin
 * sudah tersimpan, serta pengiriman bulk transfer ESC/POS.
 */
export class UsbPrinterAdapter implements PrinterAdapter {
  readonly kind = 'usb' as const;

  private readonly usbOverride?: UsbLike | null;
  private readonly defaultWidth: ReceiptWidth;

  private device: UsbDeviceLike | null = null;
  private claimedInterface: number | null = null;
  private endpointNumber: number | null = null;

  constructor(options: UsbPrinterAdapterOptions = {}) {
    this.usbOverride = options.usb;
    this.defaultWidth = options.defaultWidth ?? 32;
  }

  private getUsb(): UsbLike | null {
    if (this.usbOverride !== undefined) return this.usbOverride;
    if (typeof navigator === 'undefined') return null;
    const nav = navigator as Navigator & { usb?: UsbLike };
    return nav.usb ?? null;
  }

  isSupported(): boolean {
    const usb = this.getUsb();
    return Boolean(usb && typeof usb.getDevices === 'function');
  }

  ready(): boolean {
    return Boolean(this.device?.opened && this.endpointNumber !== null);
  }

  private async openAndClaim(device: UsbDeviceLike): Promise<void> {
    if (!device.opened) {
      await device.open();
    }

    if (!device.configuration) {
      const firstConfig = device.configurations?.[0]?.configurationValue ?? 1;
      await device.selectConfiguration(firstConfig);
    }

    const activeConfig = device.configuration ?? device.configurations?.[0];
    const target = findBulkOutTarget(activeConfig);
    if (!target) {
      throw new PrinterAdapterError(
        'DEVICE_NOT_FOUND',
        this.kind,
        'Endpoint bulk OUT tidak ditemukan pada perangkat printer USB.',
      );
    }

    await device.claimInterface(target.interfaceNumber);
    this.device = device;
    this.claimedInterface = target.interfaceNumber;
    this.endpointNumber = target.endpointNumber;
  }

  /**
   * Menyambung ulang ke perangkat USB yang sebelumnya sudah diizinkan lewat `getDevices()`
   * tanpa memerlukan gestur pengguna. Mengembalikan `true` bila berhasil terhubung.
   */
  async reconnect(): Promise<boolean> {
    const usb = this.getUsb();
    if (!usb || typeof usb.getDevices !== 'function') {
      throw new PrinterAdapterError(
        'UNSUPPORTED',
        this.kind,
        'WebUSB tidak didukung di browser/perangkat ini (gunakan AirPrint di iPad atau Chrome di Android).',
      );
    }

    const devices = await usb.getDevices();
    for (const candidate of devices) {
      try {
        await this.openAndClaim(candidate);
        return true;
      } catch {
        // Coba perangkat berizin berikutnya bila ada.
      }
    }
    return false;
  }

  async connect(): Promise<void> {
    const usb = this.getUsb();
    if (!usb || typeof usb.getDevices !== 'function') {
      throw new PrinterAdapterError(
        'UNSUPPORTED',
        this.kind,
        'WebUSB tidak didukung di browser/perangkat ini (gunakan AirPrint di iPad atau Chrome di Android).',
      );
    }

    if (await this.reconnect()) return;

    if (typeof usb.requestDevice !== 'function') {
      throw new PrinterAdapterError(
        'UNSUPPORTED',
        this.kind,
        'WebUSB requestDevice tidak tersedia di browser ini.',
      );
    }

    let device: UsbDeviceLike;
    try {
      device = await usb.requestDevice({
        filters: [{ classCode: USB_PRINTER_CLASS_CODE }],
      });
    } catch (error) {
      if (isAbortOrCancel(error)) {
        throw new PrinterAdapterError('CANCELLED', this.kind, 'Pemilihan printer USB dibatalkan.', {
          cause: error,
        });
      }
      throw new PrinterAdapterError(
        'DEVICE_NOT_FOUND',
        this.kind,
        'Gagal memilih perangkat printer USB.',
        { cause: error },
      );
    }

    try {
      await this.openAndClaim(device);
    } catch (error) {
      if (error instanceof PrinterAdapterError) throw error;
      throw new PrinterAdapterError(
        'DEVICE_NOT_FOUND',
        this.kind,
        'Gagal membuka antarmuka printer USB.',
        { cause: error },
      );
    }
  }

  async disconnect(): Promise<void> {
    const device = this.device;
    const iface = this.claimedInterface;
    this.device = null;
    this.claimedInterface = null;
    this.endpointNumber = null;

    if (!device) return;
    try {
      if (iface !== null && typeof device.releaseInterface === 'function') {
        await device.releaseInterface(iface);
      }
    } finally {
      if (device.opened) {
        await device.close();
      }
    }
  }

  /**
   * Mengirim byte ESC/POS via bulk transfer OUT.
   * Bila belum terhubung, otomatis mencoba `reconnect()` via `getDevices()` terlebih dahulu.
   */
  async writeBytes(bytes: Uint8Array): Promise<void> {
    if (!this.isSupported()) {
      throw new PrinterAdapterError(
        'UNSUPPORTED',
        this.kind,
        'WebUSB tidak didukung di browser/perangkat ini.',
      );
    }

    if (!this.ready()) {
      await this.reconnect();
    }

    if (!this.device?.opened || this.endpointNumber === null) {
      throw new PrinterAdapterError(
        'NOT_CONNECTED',
        this.kind,
        'Printer USB belum terhubung. Pasang kabel OTG dan berikan izin perangkat.',
      );
    }

    if (bytes.byteLength === 0) return;

    let result: UsbTransferResultLike;
    try {
      const payload = new Uint8Array(bytes);
      result = await this.device.transferOut(this.endpointNumber, payload);
    } catch (error) {
      throw new PrinterAdapterError(
        'WRITE_FAILED',
        this.kind,
        'Gagal mengirim data cetak ke printer USB.',
        { cause: error },
      );
    }

    if (result.status !== 'ok' || result.bytesWritten !== bytes.byteLength) {
      throw new PrinterAdapterError(
        'WRITE_FAILED',
        this.kind,
        `Transfer USB tidak lengkap (status=${result.status}, bytesWritten=${String(result.bytesWritten)}/${String(bytes.byteLength)}).`,
      );
    }
  }

  async print(receipt: ReceiptModel, options?: PrintOptions): Promise<void> {
    const width = options?.width ?? this.defaultWidth;
    const bytes = renderReceiptEscPos(receipt, width);
    await this.writeBytes(bytes);
  }
}
