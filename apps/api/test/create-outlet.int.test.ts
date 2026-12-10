// CORE_IAM-004 AC4 (lock kuota di facade) + AC6 (UUID nol, jam outlet, CHECK DB).
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CoreIam } from '../src/modules/core-iam/index.js';
import type { OutletCreateInput } from '../src/platform/provisioning/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { NIL_UUID } from '../src/platform/tenancy/tenant-context.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { count } from './provisioning-support.js';
import { makeOutlet, makeTenant, outletArgs, outletCli } from './outlet-support.js';
import { sqlState, startHarness, testPool } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

const input = (code: string, patch: Partial<OutletCreateInput> = {}): OutletCreateInput => ({
  code,
  name: `Kopi ${code}`,
  timezone: 'Asia/Jakarta',
  dayCutoff: '04:00',
  ...patch,
});

describe('create-outlet.concurrency (AC4)', () => {
  it('kuota 2, 1 outlet: dua createOutlet paralel lewat facade (tanpa lock CLI) → tepat satu berhasil', async () => {
    const t = await makeTenant(admin, 'KONK', { quota: 2 });
    await makeOutlet(admin, t, 'SNP');
    const pool = testPool(h.db.url('app'), 2);
    try {
      const db = new TenantDb(drizzle({ client: pool }));
      const out = await Promise.all(
        ['KMG', 'BLK'].map((code) =>
          db.withTenant(forSeed(t), (tx) => CoreIam.createOutlet(tx, input(code))),
        ),
      );
      expect(out.filter((r) => r.ok)).toHaveLength(1);
      expect(out.filter((r) => !r.ok)).toEqual([{ ok: false, code: 'OUTLET_QUOTA_EXCEEDED' }]);
    } finally {
      await pool.end();
    }
    expect(await count(admin, `iam.outlet where tenant_id = $1`, [t])).toBe(2);
  });
});

describe('tenant-context.nil (AC6)', () => {
  it('INSERT platform.tenant ber-id nol → ditolak CHECK', async () => {
    expect(
      await sqlState(
        admin.query(`insert into platform.tenant (id, code, name) values ($1, 'NOL', 'Nol')`, [
          NIL_UUID,
        ]),
      ),
    ).toBe('23514');
  });
});

describe('outlet-clock.facade (AC6)', () => {
  it('--timezone Asia/Makassar --day-cutoff 05:00 → CoreIam.outletClock = {Asia/Makassar, 05:00, tanggal usaha}', async () => {
    const t = await makeTenant(admin, 'KOPM');
    const r = await outletCli(h, {
      ...outletArgs('KOPM', 'MKS'),
      timezone: 'Asia/Makassar',
      'day-cutoff': '05:00',
      npwpd: '12.345',
      'receipt-header': 'Jl. Somba Opu 1',
    });
    expect(r.exit).toBe(0);
    const outletId = String(r.result?.outletId);
    // 04:59 WITA 8 Des → masih hari usaha 7 Des; 05:00 → 8 Des (CORE_IAM-009: facade menerima instan).
    const clock = (at: string) =>
      h.tenantDb.withTenant(forSeed(t), (tx) => CoreIam.outletClock(tx, outletId, new Date(at)));
    expect(await clock('2026-12-07T20:59:00Z')).toEqual({
      timezone: 'Asia/Makassar',
      businessDate: '2026-12-07',
      cutoff: '05:00',
    });
    expect(await clock('2026-12-07T21:00:00Z')).toEqual({
      timezone: 'Asia/Makassar',
      businessDate: '2026-12-08',
      cutoff: '05:00',
    });
  });
});

describe('create-outlet.integrity (AC6)', () => {
  it('facade dengan day_cutoff 13:00 / kode huruf kecil (melewati Zod) → ditolak CHECK DB, tanpa jejak', async () => {
    const t = await makeTenant(admin, 'KOPI', { quota: 5 });
    for (const bad of [input('JAM', { dayCutoff: '13:00' }), input('low', {})]) {
      const state = await sqlState(
        h.tenantDb.withTenant(forSeed(t), (tx) => CoreIam.createOutlet(tx, bad)),
      );
      expect({ code: bad.code, state }).toEqual({ code: bad.code, state: '23514' });
    }
    expect(await count(admin, `iam.outlet where tenant_id = $1`, [t])).toBe(0);
    expect(await count(admin, `platform.audit_log where tenant_id = $1`, [t])).toBe(0);
    expect(await count(admin, `platform.outbox_event where tenant_id = $1`, [t])).toBe(0);
  });
});
