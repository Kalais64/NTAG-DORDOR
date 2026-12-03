import { and, eq } from 'drizzle-orm';

import { uuidv7 } from '../../../platform/db/uuidv7.js';
import type {
  TenantDefaultsInput,
  TenantDefaultsPort,
} from '../../../platform/provisioning/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { syncSystemRoles } from '../application/sync-system-roles.js';
import { defaultRoles } from '../domain/default-roles.js';
import type { DefaultRole } from '../domain/default-roles.js';
import { role, user, userOutletRole } from './schema.js';

/** Data bawaan tenant baru (role `app`, RLS biasa): peran sistem, user owner, Owner untuk semua outlet (BR-01-5). */
export class TenantDefaultsAdapter implements TenantDefaultsPort {
  constructor(private readonly roles: readonly DefaultRole[] = defaultRoles) {}

  async apply(tx: Tx, input: TenantDefaultsInput): Promise<void> {
    await syncSystemRoles(tx, this.roles);
    await tx.insert(user).values({
      id: input.ownerUserId,
      tenantId: input.tenantId,
      accountId: input.accountId,
      displayName: input.ownerName,
    });
    const [owner] = await tx
      .select({ id: role.id })
      .from(role)
      .where(and(eq(role.code, 'owner'), eq(role.isSystem, true)));
    if (!owner) throw new Error('peran owner tidak terbentuk');
    await tx.insert(userOutletRole).values({
      id: uuidv7(),
      tenantId: input.tenantId,
      userId: input.ownerUserId,
      roleId: owner.id,
      outletId: null, // = semua outlet
    });
  }
}
