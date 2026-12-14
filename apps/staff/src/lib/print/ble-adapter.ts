import { renderReceiptEscPos, type ReceiptModel, type ReceiptWidth } from '@seduhin/contracts';

import { PrinterAdapterError, type PrinterAdapter, type PrintOptions } from './types';

/** UUID layanan GATT printer termal BLE umum (ADR-004 #2, CORE_DEVICE-002). */
export const BLE_PRINTER_SERVICE_UUIDS = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
] as const;

export const BLE_DEFAULT_CHUNK_BYTES = 180;
export const BLE_FALLBACK_CHUNK_BYTES = 20;
export const BLE_DEFAULT_CHUNK_DELAY_MS = 20;

export interface BleCharacteristicLike {
  uuid: string;
  properties?: {
    write?: boolean;
    writeWithoutResponse?: boolean;
  };
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  writeValue?(value: BufferSource): Promise<void>;
}

export interface BleServiceLike {
  uuid: string;
  getCharacteristics(): Promise<BleCharacteristicLike[]>;
}

export interface BleGattServerLike {
  connected: boolean;
  connect(): Promise<BleGattServerLike>;
  disconnect(): void;
  getPrimaryServices(): Promise<BleServiceLike[]>;
}

export interface BleDeviceLike {
  id: string;
  name?: string;
  gatt?: BleGattServerLike;
}

export interface BluetoothLike {
  requestDevice(options: {
    acceptAllDevices: boolean;
    optionalServices: string[];
  }): Promise<BleDeviceLike>;
}

export interface BlePrinterAdapterOptions {
  bluetooth?: BluetoothLike | null;
  defaultWidth?: ReceiptWidth;
  chunkSize?: number;
  fallbackChunkSize?: number;
  chunkDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isAbortOrCancel(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'NotFoundError' || error.name === 'AbortError';
}

function pickWritableCharacteristic(
  characteristics: readonly BleCharacteristicLike[],
): BleCharacteristicLike | null {
  const withoutResponse = characteristics.find(
    (c) =>
      c.properties?.writeWithoutResponse === true &&
      typeof c.writeValueWithoutResponse === 'function',
  );
  if (withoutResponse) return withoutResponse;

  const withResponse = characteristics.find(
    (c) =>
      (c.properties?.write === true || c.properties?.writeWithoutResponse === true) &&
      (typeof c.writeValue === 'function' || typeof c.writeValueWithoutResponse === 'function'),
  );
  if (withResponse) return withResponse;

  return (
    characteristics.find(
      (c) =>
        typeof c.writeValueWithoutResponse === 'function' || typeof c.writeValue === 'function',
    ) ?? null
  );
}

/**
 * Adapter printer termal Web Bluetooth (BLE GATT) untuk Android Chrome (ADR-004 #2).
 * Mengirim byte ESC/POS dalam potongan ≤180 B dengan jeda antar potongan; bila tulis potongan
 * pertama gagal (MTU kecil), otomatis turun ke 20 B dan mengingat ukuran tersebut per printer.
 */
export class BlePrinterAdapter implements PrinterAdapter {
  readonly kind = 'bluetooth' as const;

  private readonly bluetoothOverride?: BluetoothLike | null;
  private readonly defaultWidth: ReceiptWidth;
  private readonly defaultChunkSize: number;
  private readonly fallbackChunkSize: number;
  private readonly chunkDelayMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  private device: BleDeviceLike | null = null;
  private characteristic: BleCharacteristicLike | null = null;
  private readonly chunkSizeByDeviceId = new Map<string, number>();

  constructor(options: BlePrinterAdapterOptions = {}) {
    this.bluetoothOverride = options.bluetooth;
    this.defaultWidth = options.defaultWidth ?? 32;
    this.defaultChunkSize = options.chunkSize ?? BLE_DEFAULT_CHUNK_BYTES;
    this.fallbackChunkSize = options.fallbackChunkSize ?? BLE_FALLBACK_CHUNK_BYTES;
    this.chunkDelayMs = options.chunkDelayMs ?? BLE_DEFAULT_CHUNK_DELAY_MS;
    this.sleepFn = options.sleep ?? defaultSleep;
  }

  private getBluetooth(): BluetoothLike | null {
    if (this.bluetoothOverride !== undefined) return this.bluetoothOverride;
    if (typeof navigator === 'undefined') return null;
    const nav = navigator as Navigator & { bluetooth?: BluetoothLike };
    return nav.bluetooth ?? null;
  }

  isSupported(): boolean {
    const bt = this.getBluetooth();
    return Boolean(bt && typeof bt.requestDevice === 'function');
  }

  ready(): boolean {
    return Boolean(this.device?.gatt?.connected && this.characteristic);
  }

  /** Ukuran potongan aktif untuk perangkat terhubung (180 B bawaan, atau 20 B setelah fallback). */
  getChunkSize(): number {
    if (!this.device) return this.defaultChunkSize;
    return this.chunkSizeByDeviceId.get(this.device.id) ?? this.defaultChunkSize;
  }

  async connect(): Promise<void> {
    const bt = this.getBluetooth();
    if (!bt || typeof bt.requestDevice !== 'function') {
      throw new PrinterAdapterError(
        'UNSUPPORTED',
        this.kind,
        'Web Bluetooth tidak didukung di browser/perangkat ini (gunakan AirPrint di iPad atau Chrome di Android).',
      );
    }

    let device: BleDeviceLike;
    try {
      device = await bt.requestDevice({
        acceptAllDevices: true,
        optionalServices: [...BLE_PRINTER_SERVICE_UUIDS],
      });
    } catch (error) {
      if (isAbortOrCancel(error)) {
        throw new PrinterAdapterError(
          'CANCELLED',
          this.kind,
          'Pemilihan printer Bluetooth dibatalkan.',
          { cause: error },
        );
      }
      throw new PrinterAdapterError(
        'DEVICE_NOT_FOUND',
        this.kind,
        'Gagal memilih perangkat printer Bluetooth.',
        { cause: error },
      );
    }

    if (!device.gatt) {
      throw new PrinterAdapterError(
        'DEVICE_NOT_FOUND',
        this.kind,
        'Perangkat Bluetooth tidak memiliki layanan GATT.',
      );
    }

    try {
      const server = await device.gatt.connect();
      const services = await server.getPrimaryServices();
      let found: BleCharacteristicLike | null = null;

      for (const service of services) {
        const characteristics = await service.getCharacteristics();
        found = pickWritableCharacteristic(characteristics);
        if (found) break;
      }

      if (!found) {
        server.disconnect();
        throw new PrinterAdapterError(
          'DEVICE_NOT_FOUND',
          this.kind,
          'Karakteristik tulis GATT tidak ditemukan pada printer Bluetooth.',
        );
      }

      this.device = device;
      this.characteristic = found;
    } catch (error) {
      if (error instanceof PrinterAdapterError) throw error;
      throw new PrinterAdapterError(
        'DEVICE_NOT_FOUND',
        this.kind,
        'Gagal menyambung GATT ke printer Bluetooth.',
        { cause: error },
      );
    }
  }

  disconnect(): Promise<void> {
    if (this.device?.gatt?.connected) {
      this.device.gatt.disconnect();
    }
    this.device = null;
    this.characteristic = null;
    return Promise.resolve();
  }

  private async writeChunk(
    characteristic: BleCharacteristicLike,
    chunk: Uint8Array<ArrayBuffer>,
  ): Promise<void> {
    if (
      characteristic.properties?.writeWithoutResponse !== false &&
      typeof characteristic.writeValueWithoutResponse === 'function'
    ) {
      await characteristic.writeValueWithoutResponse(chunk);
      return;
    }
    if (typeof characteristic.writeValue === 'function') {
      await characteristic.writeValue(chunk);
      return;
    }
    if (typeof characteristic.writeValueWithoutResponse === 'function') {
      await characteristic.writeValueWithoutResponse(chunk);
      return;
    }
    throw new PrinterAdapterError(
      'WRITE_FAILED',
      this.kind,
      'Karakteristik Bluetooth tidak mendukung operasi tulis.',
    );
  }

  private async writeAllChunks(
    characteristic: BleCharacteristicLike,
    bytes: Uint8Array,
    chunkSize: number,
  ): Promise<void> {
    for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, bytes.byteLength);
      const chunk = bytes.slice(offset, end);
      await this.writeChunk(characteristic, chunk);
      if (end < bytes.byteLength && this.chunkDelayMs > 0) {
        await this.sleepFn(this.chunkDelayMs);
      }
    }
  }

  /**
   * Mengirim byte ESC/POS terpotong ke karakteristik GATT.
   * Jika penulisan potongan pertama gagal dengan ukuran > `fallbackChunkSize` (20 B),
   * otomatis beralih ke 20 B, mengingatnya untuk printer ini, dan mengulang dari awal.
   */
  async writeBytes(bytes: Uint8Array): Promise<void> {
    if (!this.isSupported()) {
      throw new PrinterAdapterError(
        'UNSUPPORTED',
        this.kind,
        'Web Bluetooth tidak didukung di browser/perangkat ini.',
      );
    }
    if (!this.device?.gatt?.connected || !this.characteristic) {
      throw new PrinterAdapterError(
        'NOT_CONNECTED',
        this.kind,
        'Printer Bluetooth belum terhubung. Ketuk "Hubungkan" terlebih dahulu.',
      );
    }

    const deviceId = this.device.id;
    const characteristic = this.characteristic;
    const currentChunkSize = this.chunkSizeByDeviceId.get(deviceId) ?? this.defaultChunkSize;

    if (bytes.byteLength === 0) return;

    const firstEnd = Math.min(currentChunkSize, bytes.byteLength);
    try {
      await this.writeChunk(characteristic, bytes.slice(0, firstEnd));
    } catch (firstError) {
      if (currentChunkSize > this.fallbackChunkSize) {
        this.chunkSizeByDeviceId.set(deviceId, this.fallbackChunkSize);
        try {
          await this.writeAllChunks(characteristic, bytes, this.fallbackChunkSize);
          return;
        } catch (fallbackError) {
          throw new PrinterAdapterError(
            'WRITE_FAILED',
            this.kind,
            'Gagal mengirim data cetak Bluetooth bahkan setelah fallback ke potongan 20 B.',
            { cause: fallbackError },
          );
        }
      }
      throw new PrinterAdapterError(
        'WRITE_FAILED',
        this.kind,
        'Gagal mengirim data cetak ke printer Bluetooth.',
        { cause: firstError },
      );
    }

    if (firstEnd >= bytes.byteLength) return;
    if (this.chunkDelayMs > 0) {
      await this.sleepFn(this.chunkDelayMs);
    }

    try {
      await this.writeAllChunks(characteristic, bytes.slice(firstEnd), currentChunkSize);
    } catch (error) {
      throw new PrinterAdapterError(
        'WRITE_FAILED',
        this.kind,
        'Gagal mengirim lanjutan data cetak ke printer Bluetooth.',
        { cause: error },
      );
    }
  }

  async print(receipt: ReceiptModel, options?: PrintOptions): Promise<void> {
    const width = options?.width ?? this.defaultWidth;
    const bytes = renderReceiptEscPos(receipt, width);
    await this.writeBytes(bytes);
  }
}
