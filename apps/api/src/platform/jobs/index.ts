// API publik worker event (PLATFORM-007). Modul (inti + opsional, PLATFORM-009) menandai handler dengan `@OutboxHandler`; `forJob` dan
// `runOutboxJob` sengaja tidak diekspor (hanya worker yang membuat konteks dari payload job).
export { OutboxHandler, OutboxHandlerConfigError, PermanentError } from './outbox-handler.js';
export type {
  EventCatalog,
  OutboxEvent,
  OutboxHandlerMeta,
  OutboxHandlerMethod,
} from './outbox-handler.js';
export {
  DLQ_RETENTION_SECONDS,
  MAINTENANCE_RETRY_LIMIT,
  OutboxWorkerHost,
  RETRY_LIMIT,
  discoverOutboxHandlers,
  dlqName,
} from './worker-host.js';
export type {
  MaintenanceHostOptions,
  WorkerMatrix,
  WorkerTuning,
  WorkerUrls,
} from './worker-host.js';
export {
  MAINTENANCE_JOBS,
  PURGE_AUTH_BATCH,
  PURGE_AUTH_CRON,
  PURGE_AUTH_QUEUE,
  PURGE_AUTH_TZ,
  createPurgeAuthJob,
  purgeAuthJob,
  runMaintenanceJob,
} from './maintenance/index.js';
export type {
  BoundMaintenanceRunner,
  MaintenanceJob,
  MaintenanceJobFn,
  MaintenanceJobLogger,
  MaintenanceRunResult,
} from './maintenance/index.js';
