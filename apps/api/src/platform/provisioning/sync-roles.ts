import { SyncRolesArgsSchema } from '@seduhin/contracts';
import type { RoleGrant, SyncRolesResult } from '@seduhin/contracts';

import type { TenantDb, Tx } from '../tenancy/with-tenant.js';
import { forOperator, lockOperatorTenant } from './for-operator.js';
import { ProvisionUsageError } from './provision-tenant.js';
import type { TenantCodeResolver } from './resolve-tenant-code.js';

/**
 * Penerap izin bawaan ke peran sistem tenant yang ada (CORE_IAM-002), diimplementasikan core-iam
 * (`RoleDefaultsSyncAdapter`, pola `OutletCreatorPort`). Wajib menulis audit `iam.role_defaults_synced` di `tx`
 * yang sama bila ada pasangan baru; mengembalikan pasangan yang ditambah.
 */
export interface RoleDefaultsSyncPort {
  sync(tx: Tx, input: { tenantId: string; reason: string }): Promise<RoleGrant[]>;
}

/**
 * CLI operator `roles:sync` (ADR-002 Adendum 2): argumen tak valid → `ProvisionUsageError` sebelum DB → resolve kode
 * tenant (autocommit, teraudit) → SATU transaksi `withTenant(forOperator)`: kunci `platform-cli` per tenant → port.
 * Idempoten: jalan kedua mengembalikan `added: []` tanpa audit.
 */
export class SyncTenantRoles {
  constructor(
    private readonly db: TenantDb,
    private readonly resolver: TenantCodeResolver,
    private readonly roles: RoleDefaultsSyncPort,
  ) {}

  async execute(raw: unknown): Promise<SyncRolesResult> {
    const parsed = SyncRolesArgsSchema.safeParse(raw);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => i.path.join('.') || '(root)');
      throw new ProvisionUsageError(`argumen tidak valid: ${[...new Set(fields)].join(', ')}`);
    }
    const resolved = await this.resolver.resolve(parsed.data.tenantCode);
    if (!resolved.ok) return { ok: false, code: resolved.code };
    return this.db.withTenant(forOperator(resolved.tenantId), async (tx) => {
      await lockOperatorTenant(tx);
      return {
        ok: true,
        added: await this.roles.sync(tx, { tenantId: resolved.tenantId, reason: parsed.data.note }),
      };
    });
  }
}
