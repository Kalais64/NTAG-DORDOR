import { mintTenantContext } from './tenant-context.js';
import type { TenantContext, TenantContextFields } from './tenant-context.js';

/**
 * Konteks tenant untuk seed dan test saja. Hanya boleh diimpor `src/seed/**` dan file test
 * (ditegakkan `tenant-context-sources.test.ts`; aturan dependency-cruiser diusulkan, lihat laporan PLATFORM-001).
 */
export function forSeed(
  tenantId: string,
  extra: Omit<TenantContextFields, 'tenantId'> = {},
): TenantContext {
  return mintTenantContext({ ...extra, tenantId });
}
