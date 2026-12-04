// Facade publik core-device. Modul lain dan akar komposisi hanya mengimpor dari sini.
import { nextReceiptSeq } from './application/receipt-seq.js';

export { CoreDeviceModule } from './core-device.module.js';
export { DeviceNotUsableError } from './application/receipt-seq.js';
export type { ReceiptSeq } from './application/receipt-seq.js';

/** Facade sinkron core-device; dipanggil di dalam transaksi `withTenant` pemanggil (`tx`), tenant dari RLS. */
export const CoreDevice = {
  /** Urut nota berikutnya + outlet & kode perangkat (CORE_POS-002, nomor nota `OUTLET-PERANGKAT-urut`). */
  nextReceiptSeq,
} as const;
