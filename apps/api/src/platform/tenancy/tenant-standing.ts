import { eq, ne } from 'drizzle-orm';

import { subscription, tenant } from './schema.js';
import { tenantContextOf } from './with-tenant.js';
import type { Tx } from './with-tenant.js';

export interface TenantStanding {
  /** Tenant konteks `tx` beroperasi: status `trial`/`active` DAN ada langganan yang tidak `cancelled`. */
  active: boolean;
  /** Kuota outlet langganan berjalan (BR-01-2); 0 bila tidak ada langganan berjalan. */
  outletQuota: number;
}

/**
 * Status tenant + kuota langganan untuk tenant konteks `tx` (CORE_IAM-004). Modul tidak membaca tabel `platform.*`
 * langsung; RLS `app` hanya memperlihatkan baris tenant sendiri.
 */
export async function tenantStanding(tx: Tx): Promise<TenantStanding> {
  const { tenantId } = tenantContextOf(tx);
  const [t] = await tx
    .select({ status: tenant.status })
    .from(tenant)
    .where(eq(tenant.id, tenantId));
  const [s] = await tx
    .select({ quota: subscription.outletQuota })
    .from(subscription)
    .where(ne(subscription.status, 'cancelled'));
  const live = t?.status === 'trial' || t?.status === 'active';
  return { active: live && s !== undefined, outletQuota: s?.quota ?? 0 };
}

/** Identitas tenant konteks `tx` (CORE_IAM-005 `/bo/me`); RLS `app` hanya memperlihatkan baris tenant sendiri. */
export async function tenantProfile(
  tx: Tx,
): Promise<{ id: string; name: string; status: 'trial' | 'active' | 'suspended' | 'closed' }> {
  const { tenantId } = tenantContextOf(tx);
  const [t] = await tx
    .select({ id: tenant.id, name: tenant.name, status: tenant.status })
    .from(tenant)
    .where(eq(tenant.id, tenantId));
  if (!t) throw new Error('tenant konteks tidak ditemukan');
  return t;
}
