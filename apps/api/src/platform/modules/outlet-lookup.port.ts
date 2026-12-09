import type { Tx } from '../tenancy/with-tenant.js';

export type OutletLifecycle = 'setup' | 'active' | 'temporarily_closed' | 'closed';

export interface OutletRef {
  readonly outletId: string;
  readonly code: string;
  readonly status: OutletLifecycle;
}

/**
 * Baca outlet di tenant `tx` (RLS) untuk aktivasi modul (PLATFORM-010). Platform tidak mengimpor modul
 * (`platform-not-to-modules`); implementasinya `OutletLookupAdapter` core-iam (pola `OutletCreatorPort`).
 */
export interface OutletLookupPort {
  /** `null` = tidak ada di tenant `tx` (termasuk outlet tenant lain berkode sama). */
  byCode(tx: Tx, code: string): Promise<OutletRef | null>;
  /** Semua outlet tenant `tx`, urut kode. */
  list(tx: Tx): Promise<OutletRef[]>;
}

/** Token DI (Nest `@Inject(OUTLET_LOOKUP_PORT)` saat CLI memakai kontainer Nest). */
export const OUTLET_LOOKUP_PORT = Symbol('OutletLookupPort');
