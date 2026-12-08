import { mintTenantContext } from '../tenancy/tenant-context.js';
import type { TenantContext } from '../tenancy/tenant-context.js';

/**
 * Sumber `TenantContext` dari payload job pg-boss (ARCHITECTURE §4): `tenantId` dari job yang dikirim relay
 * (`sys_relay`, diambil dari `outbox_event.tenant_id`). Job palsu tetap aman: event dibaca ulang lewat RLS
 * tenant ini, tidak terbaca = galat permanen. Label audit `job:<handler>`. Hanya `platform/jobs`.
 */
export function forJob(tenantId: string, handler: string): TenantContext {
  return mintTenantContext({ tenantId }, `job:${handler}`);
}
