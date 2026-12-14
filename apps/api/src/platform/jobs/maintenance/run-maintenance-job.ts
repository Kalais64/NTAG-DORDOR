import { Logger } from '@nestjs/common';

import type { Db } from '../../tenancy/index.js';

export type MaintenanceJobFn = (db: Db, runId: string) => Promise<Record<string, number>>;

export interface MaintenanceJobLogger {
  log(message: string): void;
  error(message: string): void;
}

export interface MaintenanceRunResult {
  readonly queue: string;
  readonly runId: string;
  readonly counts: Record<string, number>;
  readonly durationMs: number;
}

export type BoundMaintenanceRunner = (
  db: Db,
  runId: string,
  logger?: MaintenanceJobLogger,
) => Promise<MaintenanceRunResult>;

export interface MaintenanceJob {
  readonly queue: string;
  readonly cron: string;
  readonly tz: string;
  readonly run: BoundMaintenanceRunner;
}

/**
 * Pembungkus job pemeliharaan tanpa tenant (PLATFORM-012): tidak membuat TenantContext dan tidak memakai
 * transaksi tenant. Setiap panggilan fungsi SQL di dalam `fn` berjalan autocommit di pool `app`, lalu
 * pembungkus mencatat `run_id`, jumlah per fungsi, dan durasi; galat dilempar kembali agar pg-boss retry/DLQ.
 */
export function runMaintenanceJob(queue: string, fn: MaintenanceJobFn): BoundMaintenanceRunner {
  const defaultLogger = new Logger(`MaintenanceJob:${queue}`);
  return async (
    db: Db,
    runId: string,
    logger: MaintenanceJobLogger = defaultLogger,
  ): Promise<MaintenanceRunResult> => {
    const startedAt = Date.now();
    try {
      const counts = await fn(db, runId);
      const durationMs = Date.now() - startedAt;
      const summary = Object.entries(counts)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(' ');
      logger.log(
        `queue=${queue} run_id=${runId} duration_ms=${String(durationMs)}${summary ? ` ${summary}` : ''}`,
      );
      return { queue, runId, counts, durationMs };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`queue=${queue} run_id=${runId} duration_ms=${String(durationMs)} error=${msg}`);
      throw err;
    }
  };
}
