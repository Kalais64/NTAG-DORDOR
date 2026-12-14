import { renderReceiptEscPos, type ReceiptModel } from '@seduhin/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  BLE_DEFAULT_CHUNK_BYTES,
  BLE_FALLBACK_CHUNK_BYTES,
  BLE_PRINTER_SERVICE_UUIDS,
  BlePrinterAdapter,
  PrinterAdapterError,
  type BleCharacteristicLike,
  type BleDeviceLike,
  type BluetoothLike,
} from './index';

function toUint8Array(src: BufferSource): Uint8Array {
  if (src instanceof Uint8Array) return new Uint8Array(src);
  if (ArrayBuffer.isView(src)) {
    return new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
  }
  return new Uint8Array(src);
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function makeLargeReceipt(overrides: Partial<ReceiptModel> = {}): ReceiptModel {
  return {
    outletName: 'KOTA Coffee Senopati',
    npwpd: 'P1.01.0012345.01',
    header: 'Jl. Senopati No. 12\nJakarta Selatan',
    receiptNo: 'SNP-K1-0042',
    issuedAt: '14/12/2026 15:00 WIB',
    cashierName: 'Sari',
    serviceType: 'dine_in',
    customerLabel: 'Meja 9',
    lines: [
      {
        productName: 'Aren Palm Latte',
        variantName: 'Large',
        qty: 2,
        unitPrice: 38_000n,
        lineTotal: 76_000n,
        modifiers: [
          { name: 'Oat Milk', priceDelta: 8_000n },
          { name: 'Extra Shot', priceDelta: 6_000n },
        ],
      },
      {
        productName: 'Butter Croissant',
        qty: 2,
        unitPrice: 28_000n,
        lineTotal: 56_000n,
        note: 'Hangatkan sebentar',
      },
      {
        productName: 'Matcha Espresso Fusion',
        variantName: 'Medium',
        qty: 1,
        unitPrice: 42_000n,
        lineTotal: 42_000n,
      },
    ],
    totals: {
      subtotal: 174_000n,
      serviceCharge: 8_700n,
      serviceChargeLabel: '5%',
      tax: 18_270n,
      taxLabel: 'PB1 10%',
      taxMode: 'exclude',
      rounding: -470n,
      total: 200_500n,
    },
    payment: {
      kind: 'cash',
      methodLabel: 'Tunai',
      tendered: 250_000n,
      change: 49_500n,
    },
    footer: 'Terima kasih sudah berkunjung!\nInstagram: @kotacoffee',
    ...overrides,
  };
}

function createMockBluetooth(writeImpl: (chunk: Uint8Array) => Promise<void>, deviceId = 'ble-1') {
  const characteristic: BleCharacteristicLike = {
    uuid: '00002af1-0000-1000-8000-00805f9b34fb',
    properties: { writeWithoutResponse: true },
    writeValueWithoutResponse: vi.fn((data: BufferSource) => writeImpl(toUint8Array(data))),
  };
  let connected = false;
  const gatt = {
    get connected() {
      return connected;
    },
    connect: vi.fn(() => {
      connected = true;
      return Promise.resolve(gatt);
    }),
    disconnect: vi.fn(() => {
      connected = false;
    }),
    getPrimaryServices: vi.fn(() =>
      Promise.resolve([
        {
          uuid: BLE_PRINTER_SERVICE_UUIDS[0],
          getCharacteristics: vi.fn(() => Promise.resolve([characteristic])),
        },
      ]),
    ),
  };
  const device: BleDeviceLike = { id: deviceId, name: 'RPP02N Thermal', gatt };
  const requestDevice = vi.fn(() => Promise.resolve(device));
  const bluetooth: BluetoothLike = { requestDevice };
  return { bluetooth, requestDevice, device, gatt, characteristic };
}

describe('BlePrinterAdapter [CORE_DEVICE-002 AC4]', () => {
  it('memotong payload ESC/POS menjadi potongan ≤180 B secara bawaan dan mengirim seluruh byte secara utuh', async () => {
    const written: Uint8Array[] = [];
    const sleep = vi.fn(() => Promise.resolve());
    const { bluetooth, requestDevice } = createMockBluetooth((chunk) => {
      written.push(chunk);
      return Promise.resolve();
    });

    const adapter = new BlePrinterAdapter({ bluetooth, sleep });
    expect(adapter.kind).toBe('bluetooth');
    expect(adapter.isSupported()).toBe(true);
    expect(adapter.ready()).toBe(false);

    await adapter.connect();
    expect(adapter.ready()).toBe(true);
    expect(requestDevice).toHaveBeenCalledWith({
      acceptAllDevices: true,
      optionalServices: [...BLE_PRINTER_SERVICE_UUIDS],
    });

    const receipt = makeLargeReceipt();
    const expectedBytes = renderReceiptEscPos(receipt, 32);
    expect(expectedBytes.byteLength).toBeGreaterThan(BLE_DEFAULT_CHUNK_BYTES);

    await adapter.print(receipt, { width: 32 });

    expect(written.length).toBe(Math.ceil(expectedBytes.byteLength / BLE_DEFAULT_CHUNK_BYTES));
    for (const chunk of written) {
      expect(chunk.byteLength).toBeLessThanOrEqual(BLE_DEFAULT_CHUNK_BYTES);
    }
    expect(concatChunks(written)).toEqual(expectedBytes);
    expect(sleep).toHaveBeenCalledTimes(written.length - 1);
    expect(adapter.getChunkSize()).toBe(BLE_DEFAULT_CHUNK_BYTES);
  });

  it('otomatis fallback dari 180 B ke 20 B saat tulis potongan pertama gagal dan mengingat 20 B untuk cetak berikutnya', async () => {
    const written: Uint8Array[] = [];
    let attemptCount = 0;
    const sleep = vi.fn(() => Promise.resolve());

    const { bluetooth } = createMockBluetooth((chunk) => {
      attemptCount++;
      // Simulasi printer MTU kecil: tolak potongan > 20 B pada percobaan pertama
      if (chunk.byteLength > BLE_FALLBACK_CHUNK_BYTES) {
        return Promise.reject(new Error('GATT Error: Value too long for MTU'));
      }
      written.push(chunk);
      return Promise.resolve();
    }, 'ble-low-mtu');

    const adapter = new BlePrinterAdapter({ bluetooth, sleep });
    await adapter.connect();

    const receipt = makeLargeReceipt();
    const expectedBytes = renderReceiptEscPos(receipt, 32);

    await adapter.print(receipt, { width: 32 });

    // 1 percobaan gagal (180 B) + semua potongan 20 B
    const expectedChunks = Math.ceil(expectedBytes.byteLength / BLE_FALLBACK_CHUNK_BYTES);
    expect(attemptCount).toBe(1 + expectedChunks);
    expect(written).toHaveLength(expectedChunks);
    for (const chunk of written) {
      expect(chunk.byteLength).toBeLessThanOrEqual(BLE_FALLBACK_CHUNK_BYTES);
    }
    expect(concatChunks(written)).toEqual(expectedBytes);
    expect(adapter.getChunkSize()).toBe(BLE_FALLBACK_CHUNK_BYTES);

    // Cetak kedua ke printer yang sama langsung memakai 20 B tanpa gagal 180 B lagi
    written.length = 0;
    attemptCount = 0;
    await adapter.print(receipt, { width: 32 });
    expect(attemptCount).toBe(expectedChunks);
    expect(concatChunks(written)).toEqual(expectedBytes);
  });

  it('mensanitasi injeksi ESC/POS pada teks struk sebelum dikirim lewat BLE', async () => {
    const NUL = String.fromCharCode(0x00);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);

    const written: Uint8Array[] = [];
    const { bluetooth } = createMockBluetooth((chunk) => {
      written.push(chunk);
      return Promise.resolve();
    });

    const adapter = new BlePrinterAdapter({ bluetooth, chunkDelayMs: 0 });
    await adapter.connect();

    const nonCashMalicious = makeLargeReceipt({
      outletName: `Kafe${ESC}p\x01\x19\xfa${GS}V\x01${NUL}`,
      payment: { kind: 'non_cash', methodLabel: `QRIS${ESC}p\x00\x19\xfa`, tendered: 200_500n },
    });

    await adapter.print(nonCashMalicious, { width: 32 });
    const bytes = concatChunks(written);

    // Tidak ada satupun urutan `ESC p` (buka laci) pada struk non-tunai
    for (let i = 0; i < bytes.length - 1; i++) {
      expect(bytes[i] === 0x1b && bytes[i + 1] === 0x70).toBe(false);
    }
  });

  it('menangani lingkungan tanpa Web Bluetooth (mis. iPad Safari) dan belum terhubung secara bersih', async () => {
    const unsupported = new BlePrinterAdapter({ bluetooth: null });
    expect(unsupported.isSupported()).toBe(false);
    await expect(unsupported.connect()).rejects.toMatchObject({
      name: 'PrinterAdapterError',
      code: 'UNSUPPORTED',
      adapterKind: 'bluetooth',
    });
    await expect(unsupported.print(makeLargeReceipt())).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });

    const { bluetooth } = createMockBluetooth(() => Promise.resolve());
    const disconnected = new BlePrinterAdapter({ bluetooth });
    await expect(disconnected.print(makeLargeReceipt())).rejects.toBeInstanceOf(
      PrinterAdapterError,
    );
    await expect(disconnected.print(makeLargeReceipt())).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
      adapterKind: 'bluetooth',
    });
  });
});
