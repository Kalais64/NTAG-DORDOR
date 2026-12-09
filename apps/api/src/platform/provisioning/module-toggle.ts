import {
  AVAILABLE_OPTIONAL_MODULES,
  ModuleListArgsSchema,
  ModuleToggleArgsSchema,
} from '@seduhin/contracts';
import type { ModuleListResult, ModuleToggleResult } from '@seduhin/contracts';
import type { z } from 'zod';

import { DEFAULT_MATRIX, outletModuleRows, setOutletModule } from '../modules/activation.js';
import type { ModuleMatrix } from '../modules/activation.js';
import type { OutletLookupPort } from '../modules/outlet-lookup.port.js';
import type { TenantDb } from '../tenancy/with-tenant.js';
import { forOperator, lockOperatorTenant } from './for-operator.js';
import { ProvisionUsageError } from './provision-tenant.js';
import type { TenantCodeResolver } from './resolve-tenant-code.js';

function parseArgs<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const fields = parsed.error.issues.map((i) => i.path.join('.') || '(root)');
  throw new ProvisionUsageError(`argumen tidak valid: ${[...new Set(fields)].join(', ')}`);
}

/**
 * CLI operator `module:enable|module:disable` (PLATFORM-010, BP-01.S4): argumen tak valid → `ProvisionUsageError`
 * sebelum DB (tanpa audit) → resolve kode tenant (autocommit, teraudit) → SATU transaksi `withTenant(forOperator)`:
 * kunci `platform-cli` per tenant → outlet lewat `OutletLookupPort` (RLS) → `setOutletModule` (cek matrix, upsert,
 * audit, outbox). Penolakan bisnis commit (audit `rejected`); galat teknis rollback.
 */
export class ToggleOutletModule {
  constructor(
    private readonly db: TenantDb,
    private readonly resolver: TenantCodeResolver,
    private readonly outlets: OutletLookupPort,
    private readonly matrix: ModuleMatrix = DEFAULT_MATRIX,
  ) {}

  async execute(raw: unknown, enabled: boolean): Promise<ModuleToggleResult> {
    const { tenantCode, outletCode, module, note } = parseArgs(ModuleToggleArgsSchema, raw);
    const resolved = await this.resolver.resolve(tenantCode);
    if (!resolved.ok) return { ok: false, code: resolved.code };
    return this.db.withTenant(forOperator(resolved.tenantId), async (tx) => {
      await lockOperatorTenant(tx);
      const outlet = await this.outlets.byCode(tx, outletCode);
      return setOutletModule(
        tx,
        { outlet, outletCode, module, enabled, reason: note },
        this.matrix,
      );
    });
  }
}

/** CLI `module:list` (baca saja): status modul opsional tersedia per outlet tenant. */
export class ListOutletModules {
  constructor(
    private readonly db: TenantDb,
    private readonly resolver: TenantCodeResolver,
    private readonly outlets: OutletLookupPort,
  ) {}

  async execute(raw: unknown): Promise<ModuleListResult> {
    const { tenantCode, outletCode } = parseArgs(ModuleListArgsSchema, raw);
    const resolved = await this.resolver.resolve(tenantCode);
    if (!resolved.ok) return { ok: false, code: resolved.code };
    return this.db.withTenant(forOperator(resolved.tenantId), async (tx) => {
      const one = outletCode === undefined ? undefined : await this.outlets.byCode(tx, outletCode);
      if (one === null) return { ok: false, code: 'OUTLET_NOT_FOUND' };
      const outlets = one ? [one] : await this.outlets.list(tx);
      const rows = await outletModuleRows(tx);
      return {
        ok: true,
        outlets: outlets.map((o) => ({
          outletId: o.outletId,
          code: o.code,
          modules: AVAILABLE_OPTIONAL_MODULES.map((code) => ({
            code,
            enabled: rows.some((r) => r.outletId === o.outletId && r.module === code && r.enabled),
          })),
        })),
      };
    });
  }
}
