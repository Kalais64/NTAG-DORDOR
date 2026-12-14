import { sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from '../../tenancy/index.js';
import { runMaintenanceJob } from './run-maintenance-job.js';
import type { MaintenanceJob } from './run-maintenance-job.js';

export const PURGE_AUTH_QUEUE = 'maintenance.purge-auth';
export const PURGE_AUTH_CRON = '15 3 * * *';
export const PURGE_AUTH_TZ = 'Asia/Jakarta';
export const PURGE_AUTH_BATCH = 1000;

const DeletedCount = z.int().nonnegative();

/** Satu batch autocommit penghapusan family sesi mati (batch = jumlah family). */
export async function purgeAuthSessions(
  db: Db,
  runId: string,
  batch = PURGE_AUTH_BATCH,
): Promise<number> {
  const { rows } = await db.execute<{ deleted: unknown }>(
    sql`select platform.purge_auth_sessions(${batch}::int, ${runId}::uuid) as deleted`,
  );
  return DeletedCount.parse(rows[0]?.deleted);
}

/** Satu batch autocommit penghapusan grant login kedaluwarsa > 1 hari (batch = jumlah baris). */
export async function purgeLoginGrants(db: Db, batch = PURGE_AUTH_BATCH): Promise<number> {
  const { rows } = await db.execute<{ deleted: unknown }>(
    sql`select platform.purge_login_grants(${batch}::int) as deleted`,
  );
  return DeletedCount.parse(rows[0]?.deleted);
}

async function drainBatches(step: () => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await step();
    if (deleted === 0) return total;
    total += deleted;
  }
}

/**
 * Job pemeliharaan harian pembersihan `iam.auth_session` & `platform.account_login_grant` (PLATFORM-012).
 * Mengulang tiap fungsi `sys_fn` dengan batas `batch` (default 1.000) sampai mengembalikan 0; tiap panggilan
 * adalah satu statement autocommit tanpa konteks tenant.
 */
export function createPurgeAuthJob(batch = PURGE_AUTH_BATCH): MaintenanceJob {
  return {
    queue: PURGE_AUTH_QUEUE,
    cron: PURGE_AUTH_CRON,
    tz: PURGE_AUTH_TZ,
    run: runMaintenanceJob(PURGE_AUTH_QUEUE, async (db, runId) => {
      const authSessions = await drainBatches(() => purgeAuthSessions(db, runId, batch));
      const loginGrants = await drainBatches(() => purgeLoginGrants(db, batch));
      return { authSessions, loginGrants };
    }),
  };
}

export const purgeAuthJob: MaintenanceJob = createPurgeAuthJob();
