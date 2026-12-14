import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { TenantDb } from '../tenancy/with-tenant.js';
import type { Db } from '../tenancy/with-tenant.js';

export interface OpenedDb {
  readonly db: Db;
  readonly tenantDb: TenantDb;
  close(): Promise<void>;
}

/**
 * Membuka pool Postgres untuk CLI/seed di luar Nest (QA-E3-01: impor driver `pg` dan Drizzle node-postgres tetap
 * terpusat di `platform/`). Pemanggil wajib memanggil `close()` pada blok `finally`.
 */
export function openDb(connectionString: string, max = 1): OpenedDb {
  const pool = new pg.Pool({ connectionString, max });
  const db = drizzle({ client: pool });
  return {
    db,
    tenantDb: new TenantDb(db),
    async close() {
      await pool.end();
    },
  };
}
