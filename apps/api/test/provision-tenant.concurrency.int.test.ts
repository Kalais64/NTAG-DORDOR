// PLATFORM-004 AC6 (bagian 1): advisory lock menyerialkan sesi paralel sebelum menghitung rate-limit.
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { callFn, count } from './provisioning-support.js';
import { adminInsert, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;
let pool: pg.Pool;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  pool = new pg.Pool({ connectionString: h.db.url('app'), max: 3 }); // 3 koneksi = 3 sesi paralel sungguhan
});
afterAll(async () => {
  await pool.end();
  await h.stop();
});

describe('provision-tenant.concurrency (AC6)', () => {
  it('batas 5, sudah 4 audit dalam 1 jam, 3 sesi paralel → tepat 1 ok dan 2 RATE_LIMITED', async () => {
    for (let i = 0; i < 4; i++) {
      await adminInsert(admin, 'platform.audit_log', {
        id: uuidv7(),
        tenant_id: uuidv7(),
        actor_label: 'platform-cli',
        action: 'tenant.provision',
        result: 'rejected',
        entity_type: 'tenant',
        entity_id: 'x',
      });
    }
    const db = new TenantDb(drizzle({ client: pool }));
    const results = await Promise.all(
      ['PAR1', 'PAR2', 'PAR3'].map((code) => {
        const id = uuidv7();
        return callFn(db, id, { tenantId: id, code });
      }),
    );
    const codes = results.map((r) => (r.ok ? 'ok' : r.code)).sort();
    expect(codes).toEqual(['RATE_LIMITED', 'RATE_LIMITED', 'ok']);
    expect(await count(admin, 'platform.tenant')).toBe(1);
    expect(await count(admin, `platform.audit_log where action = 'tenant.provision'`)).toBe(7);
  });
});
