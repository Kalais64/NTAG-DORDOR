// PLATFORM-004 AC4 rate-limit. DB sendiri tanpa audit `tenant.provision` lain; batas = default migrasi (5/jam).
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { cli, count, validArgs } from './provisioning-support.js';
import { startHarness } from './support.js';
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

describe('provision-tenant.rate-limit (AC4)', () => {
  it('5 panggilan campuran ok/rejected dalam 1 jam → ke-6 RATE_LIMITED walau input tidak valid, diaudit', async () => {
    const { rows } = await admin.query(
      `select value from platform.platform_setting where key = 'provisioning.max_per_hour'`,
    );
    expect(rows).toEqual([{ value: 5 }]);

    const exits = [];
    for (const code of ['RL1', 'RL2', 'RL3'])
      exits.push((await cli(h.tenantDb, validArgs(code))).exit);
    exits.push((await cli(h.tenantDb, { ...validArgs('RL4'), 'owner-email': 'salah' })).exit);
    exits.push((await cli(h.tenantDb, validArgs('RL1'))).exit); // TENANT_CONFLICT
    expect(exits).toEqual([0, 0, 0, 1, 1]);

    const sixth = await cli(h.tenantDb, { ...validArgs('RL6'), 'owner-email': 'salah', note: '' });
    expect(sixth.exit).toBe(1);
    expect(sixth.result).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    const tenantId = String(sixth.result?.tenantId);
    const { rows: audit } = await admin.query(
      `select result, after->>'rejectCode' as code from platform.audit_log where tenant_id = $1`,
      [tenantId],
    );
    expect(audit).toEqual([{ result: 'rejected', code: 'RATE_LIMITED' }]);
    expect(await count(admin, `platform.audit_log where action = 'tenant.provision'`)).toBe(6);
    expect(await count(admin, 'platform.tenant')).toBe(3);
  });
});
