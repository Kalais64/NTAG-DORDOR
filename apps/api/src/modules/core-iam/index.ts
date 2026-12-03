// Facade publik core-iam. Modul lain, seed, dan akar komposisi hanya mengimpor dari sini (bukan application/ atau infra/).
import { outletClock } from './application/outlet-clock.js';
import { hasPermission } from './application/permissions.js';

export { CoreIamModule } from './core-iam.module.js';
export { OutletNotFoundError } from './application/outlet-clock.js';
export type { OutletClock } from './application/outlet-clock.js';

/** Facade sinkron core-iam; dipanggil di dalam transaksi `withTenant` pemanggil (`tx`). */
export const CoreIam = {
  /** Zona waktu + jam tutup hari outlet; `OutletNotFoundError` bila outlet tidak ada di tenant `tx`. */
  outletClock,
  /** User aktif dan peran efektifnya di outlet memegang izin (mis. `shift.open`), dibaca ulang per panggilan. */
  hasPermission,
} as const;
