import { asc } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { outlet } from '../infra/schema.js';

/**
 * `CoreIam.outletIdsOfTenant(tx)`: ID semua outlet tenant `tx` (RLS), **semua status** termasuk `setup`,
 * `temporarily_closed`, `closed`, urut id (CORE_CATALOG-003: kenaikan versi katalog per outlet).
 */
export async function outletIdsOfTenant(tx: Tx): Promise<string[]> {
  const rows = await tx.select({ id: outlet.id }).from(outlet).orderBy(asc(outlet.id));
  return rows.map((r) => r.id);
}
