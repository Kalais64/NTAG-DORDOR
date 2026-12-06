import { uuidv7 } from '../db/uuidv7.js';
import { mintTenantContext } from '../tenancy/tenant-context.js';
import type { TenantContext } from '../tenancy/tenant-context.js';

/**
 * Sumber `TenantContext` ketiga (ADR-002 Adendum 1 §4): konteks tenant BARU untuk CLI provisioning.
 * `tenantId` selalu UUIDv7 baru, tidak pernah dari argumen. Hanya `platform/provisioning` yang boleh mengimpor
 * (dependency-cruiser `for-provisioning-only-cli`).
 */
export function forProvisioning(): TenantContext {
  return mintTenantContext({ tenantId: uuidv7() }, 'platform-cli');
}
