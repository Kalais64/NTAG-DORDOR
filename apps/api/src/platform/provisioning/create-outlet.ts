import { CreateOutletArgsSchema } from '@seduhin/contracts';
import type { CreateOutletResult } from '@seduhin/contracts';

import type { TenantDb } from '../tenancy/with-tenant.js';
import { forOperator, lockOperatorTenant } from './for-operator.js';
import type { OutletCreatorPort } from './outlet-creator.port.js';
import { ProvisionUsageError } from './provision-tenant.js';
import type { TenantCodeResolver } from './resolve-tenant-code.js';

/**
 * BP-01.S2 lewat CLI operator (CORE_IAM-004): argumen tak valid → `ProvisionUsageError` sebelum DB (tanpa audit) →
 * resolve kode tenant (autocommit, teraudit) → SATU transaksi `withTenant(forOperator)`: kunci `platform-cli` per
 * tenant → `OutletCreatorPort.create`. Penolakan bisnis commit (audit `rejected`); galat teknis rollback.
 */
export class CreateOutlet {
  constructor(
    private readonly db: TenantDb,
    private readonly resolver: TenantCodeResolver,
    private readonly creator: OutletCreatorPort,
  ) {}

  async execute(raw: unknown): Promise<CreateOutletResult> {
    const parsed = CreateOutletArgsSchema.safeParse(raw);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => i.path.join('.') || '(root)');
      throw new ProvisionUsageError(`argumen tidak valid: ${[...new Set(fields)].join(', ')}`);
    }
    const { tenantCode, note, ...input } = parsed.data;
    const resolved = await this.resolver.resolve(tenantCode);
    if (!resolved.ok) return { ok: false, code: resolved.code };

    return this.db.withTenant(forOperator(resolved.tenantId), async (tx) => {
      await lockOperatorTenant(tx);
      const r = await this.creator.create(tx, { ...input, reason: note });
      return r.ok
        ? { ok: true, outletId: r.outletId, code: input.code, status: 'setup' }
        : { ok: false, code: r.code };
    });
  }
}
