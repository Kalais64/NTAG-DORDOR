import type { CreateOutletInput, CreateOutletRejectCode } from '@seduhin/contracts';

import type { Tx } from '../tenancy/with-tenant.js';

/** Isi outlet (kontrak) + alasan audit (`--note` CLI). */
export type OutletCreateInput = CreateOutletInput & { reason?: string };

export type OutletCreateRejectCode = Extract<
  CreateOutletRejectCode,
  'OUTLET_QUOTA_EXCEEDED' | 'OUTLET_CODE_TAKEN' | 'TENANT_INACTIVE'
>;

export type OutletCreateResult =
  { ok: true; outletId: string } | { ok: false; code: OutletCreateRejectCode };

/**
 * Pembuat outlet di transaksi `withTenant(forOperator)` CLI (CORE_IAM-004). Platform tidak mengimpor modul
 * (`platform-not-to-modules`); implementasinya `OutletCreatorAdapter` core-iam → `CoreIam.createOutlet`
 * (pola sama `TenantDefaultsPort`).
 */
export interface OutletCreatorPort {
  create(tx: Tx, input: OutletCreateInput): Promise<OutletCreateResult>;
}

/** Token DI (Nest `@Inject(OUTLET_CREATOR_PORT)` saat CLI memakai kontainer Nest). */
export const OUTLET_CREATOR_PORT = Symbol('OutletCreatorPort');
