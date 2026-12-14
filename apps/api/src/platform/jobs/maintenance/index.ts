import { purgeAuthJob } from './purge-auth.js';
import type { MaintenanceJob } from './run-maintenance-job.js';

export { runMaintenanceJob } from './run-maintenance-job.js';
export type {
  BoundMaintenanceRunner,
  MaintenanceJob,
  MaintenanceJobFn,
  MaintenanceJobLogger,
  MaintenanceRunResult,
} from './run-maintenance-job.js';
export {
  PURGE_AUTH_BATCH,
  PURGE_AUTH_CRON,
  PURGE_AUTH_QUEUE,
  PURGE_AUTH_TZ,
  createPurgeAuthJob,
  purgeAuthJob,
  purgeAuthSessions,
  purgeLoginGrants,
} from './purge-auth.js';

/** Daftar job pemeliharaan terjadwal yang didaftarkan `OutboxWorkerHost` saat bootstrap. */
export const MAINTENANCE_JOBS: readonly MaintenanceJob[] = [purgeAuthJob];
