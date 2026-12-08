// API publik worker event (PLATFORM-007). Modul inti menandai handler dengan `@OutboxHandler`; `forJob` dan
// `runOutboxJob` sengaja tidak diekspor (hanya worker yang membuat konteks dari payload job).
export { OutboxHandler, OutboxHandlerConfigError, PermanentError } from './outbox-handler.js';
export type { OutboxEvent, OutboxHandlerMeta } from './outbox-handler.js';
export { OutboxWorkerHost, RETRY_LIMIT, discoverOutboxHandlers, dlqName } from './worker-host.js';
export type { WorkerTuning, WorkerUrls } from './worker-host.js';
