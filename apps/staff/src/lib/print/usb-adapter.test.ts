import { renderReceiptEscPos, type ReceiptModel } from '@seduhin/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  PrinterAdapterError,
  USB_PRINTER_CLASS_CODE,
  UsbPrinterAdapter,
  type UsbDeviceLike,
  type UsbLike,
  type UsbTransferResultLike,
} from './index';

function toUint8Array(src: BufferSource): Uint8Array {
  if (src instanceof Uint8Array) return new Uint8Array(src);
  if (ArrayBuffer.isView(src)) {
    return new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
  }
  return new Uint8Array(src);
}

function makeReceipt(overrides: Partial<ReceiptModel> = {}): ReceiptModel {
  return {
    outletName: 'KOTA Coffee Kemang',
    receiptNo: 'KMG-K1-0007',
    issuedAt: '14/12/2026 16:15 WIB',
    cashierName: 'Raka',
    lines: [
      {
        productName: 'Es Kopi Susu',
        qty: 2,
        unitPrice: 25_000n,
        lineTotal: 50_000n,
      },
    ],
    totals: {
      subtotal: 50_000n,
      tax: 5_000n,
      taxLabel: 'PB1 10%',
      taxMode: 'exclude',
      total: 55_000n,
    },
    payment: {
      kind: 'cash',
      methodLabel: 'Tunai',
      tendered: 100_000n,
      change: 45_000n,
    },
    footer: 'Terima kasih',
    ...overrides,
  };
}

function createMockUsbDevice(
  transferHandler?: (ep: number, data: Uint8Array) => Promise<UsbTransferResultLike>,
) {
  let opened = false;
  const config = {
    configurationValue: 1,
    interfaces: [
      {
        interfaceNumber: 0,
        alternates: [
          {
            alternateSetting: 0,
            interfaceClass: USB_PRINTER_CLASS_CODE,
            endpoints: [
              { endpointNumber: 1, direction: 'in' as const, type: 'bulk' as const },
              { endpointNumber: 2, direction: 'out' as const, type: 'bulk' as const },
            ],
          },
        ],
      },
    ],
  };

  let activeConfig: typeof config | null = null;
  const transferred: { endpointNumber: number; bytes: Uint8Array }[] = [];

  const open = vi.fn(() => {
    opened = true;
    return Promise.resolve();
  });
  const close = vi.fn(() => {
    opened = false;
    return Promise.resolve();
  });
  const selectConfiguration = vi.fn((val: number) => {
    if (val === 1) activeConfig = config;
    return Promise.resolve();
  });
  const claimInterface = vi.fn(() => Promise.resolve());
  const releaseInterface = vi.fn(() => Promise.resolve());
  const transferOut = vi.fn((endpointNumber: number, data: BufferSource) => {
    const bytes = toUint8Array(data);
    transferred.push({ endpointNumber, bytes });
    if (transferHandler) return transferHandler(endpointNumber, bytes);
    return Promise.resolve({ status: 'ok' as const, bytesWritten: bytes.byteLength });
  });

  const device: UsbDeviceLike = {
    get opened() {
      return opened;
    },
    get configuration() {
      return activeConfig;
    },
    configurations: [config],
    productName: 'Epson TM-T82',
    open,
    close,
    selectConfiguration,
    claimInterface,
    releaseInterface,
    transferOut,
  };

  return {
    device,
    transferred,
    spies: { open, close, selectConfiguration, claimInterface, releaseInterface, transferOut },
  };
}

describe('UsbPrinterAdapter [CORE_DEVICE-002 AC4]', () => {
  it('menyambung ulang otomatis lewat navigator.usb.getDevices() tanpa requestDevice dan mengirim bulk transfer ESC/POS', async () => {
    const { device, transferred, spies } = createMockUsbDevice();
    const getDevices = vi.fn(() => Promise.resolve([device]));
    const requestDevice = vi.fn(() => Promise.resolve(device));
    const usb: UsbLike = { getDevices, requestDevice };

    const adapter = new UsbPrinterAdapter({ usb });
    expect(adapter.kind).toBe('usb');
    expect(adapter.isSupported()).toBe(true);
    expect(adapter.ready()).toBe(false);

    const receipt = makeReceipt();
    await adapter.print(receipt, { width: 48 });

    // Sambung ulang otomatis via getDevices(), bukan requestDevice()
    expect(getDevices).toHaveBeenCalledTimes(1);
    expect(requestDevice).not.toHaveBeenCalled();
    expect(spies.open).toHaveBeenCalledTimes(1);
    expect(spies.selectConfiguration).toHaveBeenCalledWith(1);
    expect(spies.claimInterface).toHaveBeenCalledWith(0);
    expect(adapter.ready()).toBe(true);

    expect(transferred).toHaveLength(1);
    expect(transferred[0]?.endpointNumber).toBe(2);
    expect(transferred[0]?.bytes).toEqual(renderReceiptEscPos(receipt, 48));

    await adapter.disconnect();
    expect(spies.releaseInterface).toHaveBeenCalledWith(0);
    expect(spies.close).toHaveBeenCalledTimes(1);
    expect(adapter.ready()).toBe(false);
  });

  it('meminta izin via requestDevice({ classCode: 7 }) bila getDevices() kosong', async () => {
    const { device } = createMockUsbDevice();
    const getDevices = vi.fn(() => Promise.resolve([]));
    const requestDevice = vi.fn(() => Promise.resolve(device));
    const usb: UsbLike = { getDevices, requestDevice };

    const adapter = new UsbPrinterAdapter({ usb });
    await adapter.connect();

    expect(getDevices).toHaveBeenCalledTimes(1);
    expect(requestDevice).toHaveBeenCalledWith({
      filters: [{ classCode: USB_PRINTER_CLASS_CODE }],
    });
    expect(adapter.ready()).toBe(true);
  });

  it('mensanitasi injeksi ESC/POS sebelum transferOut USB dan melaporkan stall/short write sebagai WRITE_FAILED', async () => {
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const { device, transferred } = createMockUsbDevice();
    const usb: UsbLike = {
      getDevices: vi.fn(() => Promise.resolve([device])),
      requestDevice: vi.fn(() => Promise.resolve(device)),
    };

    const adapter = new UsbPrinterAdapter({ usb });
    const maliciousReprint = makeReceipt({
      isReprint: true,
      outletName: `KOTA${ESC}p\x00\x19\xfa${GS}V\x01`,
    });
    await adapter.print(maliciousReprint, { width: 32 });

    const sent = transferred[0]?.bytes ?? new Uint8Array();
    for (let i = 0; i < sent.length - 1; i++) {
      expect(sent[i] === 0x1b && sent[i + 1] === 0x70).toBe(false);
    }

    // Simulasi USB stall → WRITE_FAILED
    const stalled = createMockUsbDevice(() =>
      Promise.resolve({ status: 'stall', bytesWritten: 0 }),
    );
    const stalledAdapter = new UsbPrinterAdapter({
      usb: {
        getDevices: vi.fn(() => Promise.resolve([stalled.device])),
        requestDevice: vi.fn(() => Promise.resolve(stalled.device)),
      },
    });
    await expect(stalledAdapter.print(makeReceipt())).rejects.toMatchObject({
      code: 'WRITE_FAILED',
      adapterKind: 'usb',
    });
  });

  it('menangani lingkungan tanpa WebUSB (mis. iPad Safari) dan tidak ada perangkat secara bersih', async () => {
    const unsupported = new UsbPrinterAdapter({ usb: null });
    expect(unsupported.isSupported()).toBe(false);
    await expect(unsupported.connect()).rejects.toMatchObject({
      name: 'PrinterAdapterError',
      code: 'UNSUPPORTED',
      adapterKind: 'usb',
    });
    await expect(unsupported.print(makeReceipt())).rejects.toBeInstanceOf(PrinterAdapterError);

    const emptyUsb: UsbLike = {
      getDevices: vi.fn(() => Promise.resolve([])),
      requestDevice: vi.fn(() => Promise.reject(new DOMException('Cancelled', 'NotFoundError'))),
    };
    const noDevice = new UsbPrinterAdapter({ usb: emptyUsb });
    await expect(noDevice.print(makeReceipt())).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
      adapterKind: 'usb',
    });
    await expect(noDevice.connect()).rejects.toMatchObject({
      code: 'CANCELLED',
      adapterKind: 'usb',
    });
  });
});
