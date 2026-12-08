import type { RoleGrant } from '@seduhin/contracts';

import { audit } from '../../../platform/audit/index.js';
import type { RoleDefaultsSyncPort } from '../../../platform/provisioning/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { syncSystemRoles } from '../application/sync-system-roles.js';
import type { PermissionRegistry } from '../domain/default-roles.js';

/**
 * `RoleDefaultsSyncPort` untuk CLI `roles:sync` (CORE_IAM-002): sync registry ke peran sistem tenant konteks, lalu
 * SATU audit `iam.role_defaults_synced` (ubah hak akses) di transaksi yang sama bila ada pasangan baru.
 */
export class RoleDefaultsSyncAdapter implements RoleDefaultsSyncPort {
  constructor(private readonly registry: PermissionRegistry) {}

  async sync(
    tx: Tx,
    { tenantId, reason }: { tenantId: string; reason: string },
  ): Promise<RoleGrant[]> {
    const added = await syncSystemRoles(tx, this.registry);
    if (added.length > 0) {
      await audit.record(tx, {
        action: 'iam.role_defaults_synced',
        entityType: 'tenant',
        entityId: tenantId,
        after: { added },
        reason,
      });
    }
    return added;
  }
}
