import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { PgBoss } from 'pg-boss';

// Dijalankan sebagai role `migrator` (pemilik, bukan superuser). Path sama dari src/ maupun dist/.
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../../drizzle', import.meta.url));
export const PGBOSS_SCHEMA = 'pgboss';

// ADR-001 §7: sys_relay hanya mengirim job. send() membaca versi skema + cache queue, lalu
// INSERT … RETURNING id langsung ke tabel queue: `job_common` (partisi bawaan). Karena itu queue handler
// dibuat TANPA `partition: true`; queue berpartisi sendiri butuh GRANT tambahan di migrasi.
const PGBOSS_RELAY_GRANTS = `
  GRANT USAGE ON SCHEMA ${PGBOSS_SCHEMA} TO sys_relay;
  GRANT SELECT ON ${PGBOSS_SCHEMA}.version, ${PGBOSS_SCHEMA}.queue TO sys_relay;
  GRANT INSERT, SELECT (id) ON ${PGBOSS_SCHEMA}.job, ${PGBOSS_SCHEMA}.job_common TO sys_relay;
`;

/** Migrasi Drizzle (`apps/api/drizzle`), lalu pasang/upgrade schema pg-boss dan GRANT relay. Idempoten. */
export async function runMigrations(migratorUrl: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: migratorUrl, max: 1 });
  try {
    await migrate(drizzle({ client: pool }), { migrationsFolder: MIGRATIONS_FOLDER });
    const boss = new PgBoss({
      connectionString: migratorUrl,
      schema: PGBOSS_SCHEMA,
      supervise: false,
      schedule: false,
      registerInstance: false,
    });
    await boss.start();
    await boss.stop({ graceful: false });
    await pool.query(PGBOSS_RELAY_GRANTS);
  } finally {
    await pool.end();
  }
}
