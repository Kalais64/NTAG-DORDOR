import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { assertTenantContext } from './tenant-context.js';
import type { TenantContext } from './tenant-context.js';

export type Db = NodePgDatabase;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Satu-satunya pintu akses data tenant. Setiap panggilan = satu transaksi; konteks dipasang dengan
 * `set_config(…, true)` (lokal transaksi), jadi tidak bocor ke pemakai koneksi pool berikutnya.
 * Repository wajib menerima `tx`, bukan `db`.
 */
export class TenantDb {
  constructor(private readonly db: Db) {}

  async withTenant<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
    assertTenantContext(ctx); // gagal sebelum query apa pun
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.tenant_id', ${ctx.tenantId}, true),
                   set_config('app.outlet_id', ${ctx.outletId ?? ''}, true),
                   set_config('app.user_id', ${ctx.userId ?? ''}, true),
                   set_config('app.device_id', ${ctx.deviceId ?? ''}, true)`,
      );
      return fn(tx);
    });
  }
}
