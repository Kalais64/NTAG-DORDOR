import { describe, expect, it, vi } from 'vitest';

import { AUDIT_ACTIONS } from '../../audit/actions.js';
import type { Db } from '../../tenancy/index.js';
import {
  PURGE_AUTH_BATCH,
  PURGE_AUTH_CRON,
  PURGE_AUTH_QUEUE,
  PURGE_AUTH_TZ,
  createPurgeAuthJob,
  runMaintenanceJob,
} from './index.js';

function fakeDb(results: number[]): { db: Db; execute: ReturnType<typeof vi.fn> } {
  let idx = 0;
  const execute = vi.fn(() => {
    const deleted = results[idx++] ?? 0;
    return Promise.resolve({ rows: [{ deleted }] });
  });
  return { db: { execute } as unknown as Db, execute };
}

describe('runMaintenanceJob (PLATFORM-012)', () => {
  it('menjalankan fn tanpa TenantContext dan mencatat run_id, hitungan, durasi', async () => {
    const { db } = fakeDb([]);
    const logger = { log: vi.fn(), error: vi.fn() };
    const runner = runMaintenanceJob('maintenance.sample', async (passedDb, runId) => {
      expect(passedDb).toBe(db);
      expect(runId).toBe('01950000-0000-7000-8000-000000000001');
      return Promise.resolve({ alpha: 3, beta: 0 });
    });

    const res = await runner(db, '01950000-0000-7000-8000-000000000001', logger);
    expect(res).toMatchObject({
      queue: 'maintenance.sample',
      runId: '01950000-0000-7000-8000-000000000001',
      counts: { alpha: 3, beta: 0 },
    });
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
    expect(logger.log).toHaveBeenCalledTimes(1);
    expect(logger.log.mock.calls[0]?.[0]).toMatch(
      /^queue=maintenance\.sample run_id=01950000-0000-7000-8000-000000000001 duration_ms=\d+ alpha=3 beta=0$/,
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('mencatat log error dan melempar ulang galat agar pg-boss retry/DLQ', async () => {
    const { db } = fakeDb([]);
    const logger = { log: vi.fn(), error: vi.fn() };
    const runner = runMaintenanceJob('maintenance.fail', () =>
      Promise.reject(new Error('db timeout')),
    );

    await expect(runner(db, '01950000-0000-7000-8000-000000000002', logger)).rejects.toThrow(
      'db timeout',
    );
    expect(logger.log).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error.mock.calls[0]?.[0]).toMatch(
      /^queue=maintenance\.fail run_id=01950000-0000-7000-8000-000000000002 duration_ms=\d+ error=db timeout$/,
    );
  });
});

describe('purgeAuthJob (PLATFORM-012)', () => {
  it('jadwal & batch default sesuai kontrak (15 3 * * *, Asia/Jakarta, batch=1000)', () => {
    const job = createPurgeAuthJob();
    expect(job.queue).toBe(PURGE_AUTH_QUEUE);
    expect(job.queue).toBe('maintenance.purge-auth');
    expect(job.cron).toBe(PURGE_AUTH_CRON);
    expect(job.cron).toBe('15 3 * * *');
    expect(job.tz).toBe(PURGE_AUTH_TZ);
    expect(job.tz).toBe('Asia/Jakarta');
    expect(PURGE_AUTH_BATCH).toBe(1000);
  });

  it('mengulang kedua fungsi sys_fn sampai masing-masing mengembalikan 0 dan menjumlahkan hasil', async () => {
    // purge_auth_sessions: 3, 2, 0 → total 5 (3 panggilan)
    // purge_login_grants: 2, 2, 1, 0 → total 5 (4 panggilan)
    const { db, execute } = fakeDb([3, 2, 0, 2, 2, 1, 0]);
    const logger = { log: vi.fn(), error: vi.fn() };
    const job = createPurgeAuthJob(2);

    const res = await job.run(db, '01950000-0000-7000-8000-000000000003', logger);
    expect(res.counts).toEqual({ authSessions: 5, loginGrants: 5 });
    expect(execute).toHaveBeenCalledTimes(7);
    expect(logger.log).toHaveBeenCalledTimes(1);
    expect(logger.log.mock.calls[0]?.[0]).toContain('authSessions=5 loginGrants=5');
  });

  it('mendaftarkan action audit auth_session.purge (entityType tenant, writer sys_fn, after wajib)', () => {
    expect(AUDIT_ACTIONS['auth_session.purge']).toEqual({
      entityType: 'tenant',
      requiresReason: false,
      requiresBefore: false,
      requiresAfter: true,
      writer: 'sys_fn',
    });
  });
});
