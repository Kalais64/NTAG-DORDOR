import { sql } from 'drizzle-orm';

import { mintTenantContext } from '../tenancy/tenant-context.js';
import type { TenantContext } from '../tenancy/tenant-context.js';
import { tenantContextOf } from '../tenancy/with-tenant.js';
import type { Tx } from '../tenancy/with-tenant.js';

/**
 * Sumber `TenantContext` CLI operator untuk tenant yang SUDAH ada (ADR-002 Adendum 2, CORE_IAM-004): konteks tanpa
 * outlet berlabel `platform-cli`, dibangun hanya dari `tenantId` keluaran `TenantCodeResolver` (bukan argumen).
 * Tidak diekspor dari index; pemanggil dibatasi `tenant-context-sources.test.ts`.
 */
export function forOperator(tenantId: string): TenantContext {
  return mintTenantContext({ tenantId }, 'platform-cli');
}

/**
 * Kunci per tenant untuk perintah CLI (Adendum 2 butir 6): diambil di awal transaksi, sebelum membaca state, sehingga
 * dua perintah operator pada tenant yang sama berjalan berurutan.
 */
export async function lockOperatorTenant(tx: Tx): Promise<void> {
  const key = `platform-cli:${tenantContextOf(tx).tenantId}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}
