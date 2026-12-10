import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import type { OutletResolverPort } from '../../../platform/auth/outlet-resolver.port.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { outlet } from './schema.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Implementasi `OutletResolverPort` (CORE_IAM-010): outlet target route backoffice dari path, dibaca di `tx` withTenant
 * konteks token (RLS). Bukan UUID (cegah galat cast 500), outlet tenant lain, atau tidak ada → `null` (404 identik).
 */
@Injectable()
export class OutletResolverAdapter implements OutletResolverPort {
  async resolveOutlet(tx: Tx, outletId: string): Promise<{ id: string } | null> {
    if (!UUID.test(outletId)) return null;
    const [row] = await tx.select({ id: outlet.id }).from(outlet).where(eq(outlet.id, outletId));
    return row ?? null;
  }
}
