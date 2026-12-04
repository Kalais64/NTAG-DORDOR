import { eq } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { outlet } from '../infra/schema.js';
import { OutletNotFoundError } from './outlet-clock.js';

/** `CoreIam.outletCode(tx, outletId)`: kode outlet (prefiks nomor nota, CORE_POS-002); RLS = tenant `tx`. */
export async function outletCode(tx: Tx, outletId: string): Promise<string> {
  const [row] = await tx.select({ code: outlet.code }).from(outlet).where(eq(outlet.id, outletId));
  if (!row) throw new OutletNotFoundError(outletId);
  return row.code;
}
