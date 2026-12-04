import type { Tx } from '../tenancy/with-tenant.js';

export interface TenantDefaultsInput {
  tenantId: string;
  ownerUserId: string;
  accountId: string;
  ownerName: string;
}

/**
 * Data bawaan tenant baru (peran sistem, user owner, penugasan Owner semua outlet), dijalankan di transaksi
 * provisioning sebagai `app`. Didefinisikan di platform agar platform tidak mengimpor modul; implementasinya
 * `TenantDefaultsAdapter` di core-iam (pola port seperti `DeviceStatusPort`).
 */
export interface TenantDefaultsPort {
  apply(tx: Tx, input: TenantDefaultsInput): Promise<void>;
}

/** Token DI (Nest `@Inject(TENANT_DEFAULTS_PORT)` saat modul Nest dipasang). */
export const TENANT_DEFAULTS_PORT = Symbol('TenantDefaultsPort');
