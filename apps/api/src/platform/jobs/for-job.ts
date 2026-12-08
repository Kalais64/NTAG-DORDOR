import { TenantContextError, mintTenantContext } from '../tenancy/tenant-context.js';
import type { TenantContext } from '../tenancy/tenant-context.js';
import { PermanentError } from './outbox-handler.js';

/**
 * Sumber `TenantContext` dari payload job pg-boss (ARCHITECTURE §4): `tenantId` dari job yang dikirim relay
 * (`sys_relay`, diambil dari `outbox_event.tenant_id`). Job palsu tetap aman: event dibaca ulang lewat RLS
 * tenant ini, tidak terbaca = galat permanen. Label audit `job:<handler>`. Hanya `platform/jobs`.
 * `tenantId` yang lolos `z.uuid()` tetapi ditolak konteks tenant (UUID nil/max, varian non-RFC) tidak akan
 * pernah sah di percobaan berikutnya: `PermanentError` (langsung DLQ), bukan galat biasa yang di-retry.
 */
export function forJob(tenantId: string, handler: string): TenantContext {
  try {
    return mintTenantContext({ tenantId }, `job:${handler}`);
  } catch (err) {
    if (err instanceof TenantContextError) throw new PermanentError(`tenantId job: ${err.message}`);
    throw err;
  }
}
