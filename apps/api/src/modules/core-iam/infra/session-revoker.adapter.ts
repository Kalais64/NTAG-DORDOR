import type { SessionRevokerPort } from '../../../platform/provisioning/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { lockBackofficeFamilies, revokeFamily } from './session-families.js';

/** `SessionRevokerPort` untuk CLI `account:reset-password` (CORE_IAM-008); baris di luar tenant `tx` tak terlihat (RLS). */
export class SessionRevokerAdapter implements SessionRevokerPort {
  constructor(private readonly now: () => Date = () => new Date()) {}

  async lockTenantBackoffice(tx: Tx, tenantId: string): Promise<void> {
    await lockBackofficeFamilies(tx, tenantId);
  }

  async revokeBackofficeSessions(
    tx: Tx,
    tenantId: string,
    userId: string,
  ): Promise<{ revoked: number }> {
    const now = this.now();
    let revoked = 0;
    for (const f of await lockBackofficeFamilies(tx, tenantId, userId))
      revoked += await revokeFamily(tx, tenantId, f, now);
    return { revoked };
  }
}
