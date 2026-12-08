import { isCoreModule, OUTLET_MODULE_DISABLED, OUTLET_MODULE_ENABLED } from '@seduhin/contracts';
import type { ModuleCode } from '@seduhin/contracts';
import { eq } from 'drizzle-orm';

import type { Clock } from '../clock/clock.js';
import type { RelayPublished } from '../outbox/index.js';
import type { TenantContext } from '../tenancy/tenant-context.js';
import type { TenantDb, Tx } from '../tenancy/with-tenant.js';
import { outletModule } from './schema.js';

/** Cache status modul per (tenant, outlet) untuk ModuleGuard (aturan sistem). */
export const MODULE_CACHE_TTL_MS = 60_000;
const CHANGE_TYPES = new Set<string>([OUTLET_MODULE_ENABLED.type, OUTLET_MODULE_DISABLED.type]);

export interface OutletModuleRow {
  readonly module: string;
  readonly enabled: boolean;
  readonly config: unknown;
}

/**
 * Facade status modul (PLATFORM-009), boleh dipakai modul: modul inti selalu aktif; opsional = baris `outlet_module`
 * `enabled` (tidak ada baris = nonaktif). Dibaca di `tx` milik pemanggil (RLS tenant), outlet difilter eksplisit.
 */
export class ModuleStatus {
  private readonly cache = new Map<string, { at: number; enabled: ReadonlySet<string> }>();

  constructor(private readonly clock: Clock) {}

  async isEnabled(tx: Tx, outletId: string, code: ModuleCode): Promise<boolean> {
    if (isCoreModule(code)) return true;
    return (await this.forOutlet(tx, outletId)).some((r) => r.module === code && r.enabled);
  }

  forOutlet(tx: Tx, outletId: string): Promise<OutletModuleRow[]> {
    return tx
      .select({
        module: outletModule.module,
        enabled: outletModule.enabled,
        config: outletModule.config,
      })
      .from(outletModule)
      .where(eq(outletModule.outletId, outletId));
  }

  /** Untuk ModuleGuard: cache ≤60 dtk per (tenant, outlet) konteks token; diisi hanya lewat `withTenant(ctx)`. */
  async isEnabledCached(
    db: TenantDb,
    ctx: TenantContext,
    outletId: string,
    code: ModuleCode,
  ): Promise<boolean> {
    if (isCoreModule(code)) return true;
    const key = `${ctx.tenantId}:${outletId}`;
    const now = this.clock.now().getTime();
    let hit = this.cache.get(key);
    if (!hit || now - hit.at < 0 || now - hit.at >= MODULE_CACHE_TTL_MS) {
      const rows = await db.withTenant(ctx, (tx) => this.forOutlet(tx, outletId));
      hit = { at: now, enabled: new Set(rows.filter((r) => r.enabled).map((r) => r.module)) };
      this.cache.set(key, hit);
    }
    return hit.enabled.has(code);
  }

  /**
   * Pelanggan `RelayPublished`: `OutletModuleEnabled/Disabled` membuang cache outlet itu (event tanpa outlet → seluruh
   * tenant). Hanya di instance yang menjalankan relay; instance lain bergantung TTL sampai ARCH §9 (LISTEN/NOTIFY).
   */
  readonly onPublished = (batch: readonly RelayPublished[]): void => {
    for (const e of batch) {
      if (!CHANGE_TYPES.has(e.type)) continue;
      if (e.outletId !== null) this.cache.delete(`${e.tenantId}:${e.outletId}`);
      else
        for (const k of this.cache.keys()) if (k.startsWith(`${e.tenantId}:`)) this.cache.delete(k);
    }
  };
}
