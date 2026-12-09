import { asc, eq } from 'drizzle-orm';

import type { OutletLookupPort, OutletRef } from '../../../platform/modules/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { outlet } from './schema.js';

const columns = { outletId: outlet.id, code: outlet.code, status: outlet.status };

/**
 * `OutletLookupPort` untuk CLI `module:*` (PLATFORM-010): baca `iam.outlet` di `tx` withTenant pemanggil. RLS menyaring
 * tenant, jadi kode outlet milik tenant lain = `null` (OUTLET_NOT_FOUND), walau kodenya sama.
 */
export class OutletLookupAdapter implements OutletLookupPort {
  async byCode(tx: Tx, code: string): Promise<OutletRef | null> {
    const [row] = await tx.select(columns).from(outlet).where(eq(outlet.code, code));
    return row ?? null;
  }

  list(tx: Tx): Promise<OutletRef[]> {
    return tx.select(columns).from(outlet).orderBy(asc(outlet.code));
  }
}
