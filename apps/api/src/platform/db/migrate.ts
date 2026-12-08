import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { PgBoss } from 'pg-boss';

// Dijalankan sebagai role `migrator` (pemilik, bukan superuser). Path sama dari src/ maupun dist/.
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../../drizzle', import.meta.url));
export const PGBOSS_SCHEMA = 'pgboss';
const S = PGBOSS_SCHEMA;

// ADR-001 Amandemen 1 butir 3: schema pgboss milik `sys_boss`. Instalasi lama (milik `migrator`) dialihkan per
// objek, bukan REASSIGN OWNED (berlaku ke seluruh DB). Indeks, partisi toast, sequence ber-OWNED BY, tipe baris
// dan tipe array ikut tabel/elemennya. Idempoten: objek yang sudah milik sys_boss dilewati.
const PGBOSS_OWNERSHIP = `
  CREATE SCHEMA IF NOT EXISTS ${S} AUTHORIZATION sys_boss;
  DO $$
  DECLARE
    r record;
    legacy boolean := (SELECT nspowner <> 'sys_boss'::regrole FROM pg_namespace WHERE nspname = '${S}');
  BEGIN
    -- Pemilik baru objek wajib punya CREATE di schema; schema dialihkan terakhir (sesudahnya migrator tanpa USAGE).
    IF legacy THEN
      GRANT CREATE ON SCHEMA ${S} TO sys_boss;
    END IF;
    FOR r IN SELECT c.oid::regclass AS o FROM pg_class c
              WHERE c.relnamespace = '${S}'::regnamespace AND c.relkind IN ('r','p','v','m','f')
                AND c.relowner <> 'sys_boss'::regrole LOOP
      EXECUTE format('ALTER TABLE %s OWNER TO sys_boss', r.o);
    END LOOP;
    FOR r IN SELECT c.oid::regclass AS o FROM pg_class c
              WHERE c.relnamespace = '${S}'::regnamespace AND c.relkind = 'S'
                AND c.relowner <> 'sys_boss'::regrole LOOP
      EXECUTE format('ALTER SEQUENCE %s OWNER TO sys_boss', r.o);
    END LOOP;
    FOR r IN SELECT p.oid::regprocedure AS o FROM pg_proc p
              WHERE p.pronamespace = '${S}'::regnamespace AND p.proowner <> 'sys_boss'::regrole LOOP
      EXECUTE format('ALTER ROUTINE %s OWNER TO sys_boss', r.o);
    END LOOP;
    FOR r IN SELECT t.oid::regtype AS o FROM pg_type t LEFT JOIN pg_class c ON c.oid = t.typrelid
              WHERE t.typnamespace = '${S}'::regnamespace AND t.typowner <> 'sys_boss'::regrole
                AND (t.typtype IN ('e','d','r') OR (t.typtype = 'c' AND c.relkind = 'c')) LOOP
      EXECUTE format('ALTER TYPE %s OWNER TO sys_boss', r.o);
    END LOOP;
    IF legacy THEN
      ALTER SCHEMA ${S} OWNER TO sys_boss;
    END IF;
  END $$;
`;

// Dijalankan sebagai sys_boss (pemilik) setelah pasang/upgrade; REVOKE dulu agar hak persis tabel Amandemen 1
// (drift dibersihkan, termasuk hak kolom dan GRANT ke PUBLIC). sys_relay (§7, butir 1): hanya `send` = INSERT …
// RETURNING id. app (butir 2): worker fetch/complete/fail/retry/dead letter. Fungsi: hanya EXECUTE bawaan PUBLIC
// (SECURITY INVOKER, dicek rls-catalog). Queue handler dibuat TANPA `partition: true` (tabel partisi tak tercakup).
const PGBOSS_GRANTS = `
  REVOKE ALL ON ALL TABLES IN SCHEMA ${S} FROM PUBLIC, app, sys_relay;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${S} FROM PUBLIC, app, sys_relay;
  REVOKE ALL ON ALL ROUTINES IN SCHEMA ${S} FROM app, sys_relay;
  REVOKE ALL ON SCHEMA ${S} FROM PUBLIC, app, sys_relay;
  GRANT USAGE ON SCHEMA ${S} TO sys_relay, app;
  GRANT SELECT ON ${S}.version, ${S}.queue TO sys_relay, app;
  GRANT INSERT, SELECT (id) ON ${S}.job, ${S}.job_common TO sys_relay;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ${S}.job, ${S}.job_common TO app;
`;

/**
 * Migrasi Drizzle (`apps/api/drizzle`), lalu pasang/upgrade pg-boss sebagai pemiliknya `sys_boss` (migrator lewat
 * `SET ROLE`, keanggotaan INHERIT FALSE) dan GRANT runtime. Idempoten.
 */
export async function runMigrations(migratorUrl: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: migratorUrl, max: 1 });
  const client = new pg.Client({ connectionString: migratorUrl });
  try {
    await migrate(drizzle({ client: pool }), { migrationsFolder: MIGRATIONS_FOLDER });
    await pool.query(PGBOSS_OWNERSHIP);
    await client.connect();
    await client.query('SET ROLE sys_boss');
    const boss = new PgBoss({
      db: { executeSql: (text, values) => client.query(text, values) },
      schema: PGBOSS_SCHEMA,
      createSchema: false, // CREATE SCHEMA butuh hak CREATE di database; schema dibuat migrator di atas
      supervise: false,
      schedule: false,
      registerInstance: false,
      persistQueueStats: false,
    });
    await boss.start();
    await boss.stop({ graceful: false });
    await client.query(PGBOSS_GRANTS);
  } finally {
    await client.end().catch(() => undefined);
    await pool.end();
  }
}
