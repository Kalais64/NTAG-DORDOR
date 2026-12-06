import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { TenantContextError, assertTenantContext } from './tenant-context.js';
import type { TenantContext } from './tenant-context.js';

export type Db = NodePgDatabase;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const contexts = new WeakMap<object, TenantContext>();
/** Transaksi yang menulis outbox: setelah commit relay dibangunkan sekali (PLATFORM-006). */
const wakeAfterCommit = new WeakSet<object>();

/** Penerima sinyal pasca-commit (`RelayWaker` di `platform/outbox`); struktural agar tenancy tidak mengimpor outbox. */
export interface CommitSignal {
  wake(): void;
}

/** @internal Hanya `outbox.add`: tandai `tx` agar relay dibangunkan setelah commit (rollback = tidak). */
export function markWakeAfterCommit(tx: Tx): void {
  wakeAfterCommit.add(tx);
}

/** Konteks yang dipasang `withTenant` untuk `tx` ini (penulis platform, mis. `audit.record`). */
export function tenantContextOf(tx: Tx): TenantContext {
  const ctx = contexts.get(tx);
  if (!ctx) throw new TenantContextError('tx bukan transaksi withTenant');
  return ctx;
}

/**
 * Satu-satunya pintu akses data tenant. Setiap panggilan = satu transaksi; konteks dipasang dengan
 * `set_config(…, true)` (lokal transaksi), jadi tidak bocor ke pemakai koneksi pool berikutnya.
 * Repository wajib menerima `tx`, bukan `db`.
 */
export class TenantDb {
  /** `signal` kosong (CLI, seed, test) = tanpa bangun in-process; event terbit lewat poll relay. */
  constructor(
    private readonly db: Db,
    private readonly signal?: CommitSignal,
  ) {}

  async withTenant<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
    assertTenantContext(ctx); // gagal sebelum query apa pun
    const [result, wake] = await this.db.transaction(async (tx): Promise<[T, boolean]> => {
      await tx.execute(
        sql`select set_config('app.tenant_id', ${ctx.tenantId}, true),
                   set_config('app.outlet_id', ${ctx.outletId ?? ''}, true),
                   set_config('app.user_id', ${ctx.userId ?? ''}, true),
                   set_config('app.device_id', ${ctx.deviceId ?? ''}, true)`,
      );
      contexts.set(tx, ctx);
      const out = await fn(tx);
      return [out, wakeAfterCommit.has(tx)];
    });
    if (wake) this.signal?.wake(); // setelah COMMIT berhasil; galat/rollback melempar sebelum baris ini
    return result;
  }
}
