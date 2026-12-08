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
  OutboxWorkerHost,
  RETRY_LIMIT,
  discoverOutboxHandlers,
  dlqName,
} from './worker-host.js';
export type { WorkerMatrix, WorkerTuning, WorkerUrls } from './worker-host.js';
