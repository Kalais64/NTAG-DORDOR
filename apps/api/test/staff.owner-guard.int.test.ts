// CORE_IAM-007 regresi QA-I007-01 (BR-01-5 Owner tenant-wide terakhir + balapan paralel),
// QA-I007-02 (CORE_IAM-010 eskalasi cakupan 'all' dari Owner per-outlet), dan
// QA-I007-03 (kanonisasi urutan outlets pada simpan & audit).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uuidv7 } from '../src/platform/db/uuidv7.js';
import {
  I,
  Yudi,
  auditsOf,
  code,
  kasir,
  rina,
  staffOf,
  startStaffHarness,
  yudi,
} from './staff-support.js';
import type { Res, StaffHarness, Who } from './staff-support.js';

const ROUNDS = 5;
let x: StaffHarness;
beforeAll(async () => {
  x = await startStaffHarness();
});
afterAll(async () => {
  await x.stop();
});

async function restoreTenantWideOwners(): Promise<void> {
  await x.admin.query(`update iam."user" set status = 'active' where id = any($1)`, [
    [I.user.Rina, Yudi],
  ]);
  await x.admin.query(`delete from iam.user_outlet_role where user_id = any($1)`, [
    [I.user.Rina, Yudi],
  ]);
  for (const uid of [I.user.Rina, Yudi]) {
    await x.admin.query(
      `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
         select platform.uuid_v7(), tenant_id, $2, id, null from iam.role
          where tenant_id = $1 and code = 'owner' and is_system`,
      [I.tenant.A, uid],
    );
  }
}

async function activeTenantWideOwners(): Promise<number> {
  const { rows } = await x.admin.query<{ n: number }>(
    `select count(distinct u.id)::int as n from iam."user" u
       join iam.user_outlet_role a on a.user_id = u.id and a.outlet_id is null
       join iam.role r on r.id = a.role_id and r.code = 'owner' and r.is_system
      where u.tenant_id = $1 and u.status = 'active'
        and not exists (
          select 1 from iam.user_outlet_role ov
            join iam.role ovr on ovr.tenant_id = ov.tenant_id and ovr.id = ov.role_id
           where ov.tenant_id = u.tenant_id
             and ov.user_id = u.id
             and ov.outlet_id is not null
             and not (ovr.code = 'owner' and ovr.is_system)
        )`,
    [I.tenant.A],
  );
  return rows[0]?.n ?? 0;
}

async function waitAdvisory(n: number): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const { rows } = await x.admin.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and usename = 'app' and wait_event = 'advisory'`,
    );
    if ((rows[0]?.n ?? 0) >= n) return;
    if (Date.now() - t0 > 10_000) throw new Error(`hanya ${String(rows[0]?.n)} tertahan`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function runLockedRace(fn: () => Promise<Res[]>): Promise<Res[]> {
  const c = await x.h.db.connect('admin');
  let pending: Promise<Res[]>;
  try {
    await c.query(`select pg_advisory_lock(hashtextextended('iam.owner-guard:' || $1, 0))`, [
      I.tenant.A,
    ]);
    pending = fn();
    await waitAdvisory(2);
  } finally {
    await c.query(`select pg_advisory_unlock_all()`);
    await c.end();
  }
  return pending;
}

const outcome = (rs: Res[]) =>
  rs.map((r) => (r.statusCode === 200 ? 200 : code(r).join(' '))).sort();

describe('QA-I007-01: BR-01-5 Owner tenant-wide terakhir', () => {
  it(`balapan nonaktif paralel 2 Owner 'all' saat ada Owner per-outlet & Owner override → tepat satu 200, satu 409 LAST_OWNER (${String(ROUNDS)}×)`, async () => {
    const scopedId = uuidv7();
    const narrowedId = uuidv7();
    await x.addStaff(scopedId, I.tenant.A, 'Scoped Owner', 'owner', [I.outlet.A_SNP]);
    await x.addStaff(narrowedId, I.tenant.A, 'Narrowed Owner', 'owner', []);
    await x.admin.query(
      `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
         select platform.uuid_v7(), tenant_id, $2, id, $3 from iam.role
          where tenant_id = $1 and code = 'kasir' and is_system`,
      [I.tenant.A, narrowedId, I.outlet.A_KMG],
    );

    for (let i = 0; i < ROUNDS; i++) {
      await restoreTenantWideOwners();
      const rs = await runLockedRace(() =>
        Promise.all([
          x.call(rina, 'PATCH', `/iam/staff/${Yudi}`, { status: 'disabled' }),
          x.call(yudi, 'PATCH', `/iam/staff/${I.user.Rina}`, { status: 'disabled' }),
        ]),
      );
      expect(outcome(rs)).toEqual([200, '409 LAST_OWNER']);
      expect(await activeTenantWideOwners()).toBe(1);
    }

    // Owner per-outlet tetap boleh dinonaktifkan oleh Owner tenant-wide tanpa memicu LAST_OWNER.
    await restoreTenantWideOwners();
    expect(
      (await x.call(rina, 'PATCH', `/iam/staff/${scopedId}`, { status: 'disabled' })).statusCode,
    ).toBe(200);
    await x.admin.query(`update iam."user" set status = 'disabled' where id = $1`, [narrowedId]);
  });

  it(`balapan penyempitan outlets paralel 2 Owner 'all' → satu 200, satu 409 LAST_OWNER (${String(ROUNDS)}×)`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      await restoreTenantWideOwners();
      const rs = await runLockedRace(() =>
        Promise.all([
          x.call(rina, 'PATCH', `/iam/staff/${Yudi}`, { outlets: [I.outlet.A_SNP] }),
          x.call(yudi, 'PATCH', `/iam/staff/${I.user.Rina}`, { outlets: [I.outlet.A_SNP] }),
        ]),
      );
      expect(outcome(rs)).toEqual([200, '409 LAST_OWNER']);
      expect(await activeTenantWideOwners()).toBe(1);
    }
    await restoreTenantWideOwners();
  });
});

describe("QA-I007-02: CORE_IAM-010 hak 'all' wajib hasAllTenantWide", () => {
  it("Owner eksplisit [SNP, KMG] (tanpa outlet_id NULL) ditolak 403 untuk 'all' & target 'all', tetap boleh dalam scope", async () => {
    await restoreTenantWideOwners();
    const localId = uuidv7();
    await x.addStaff(localId, I.tenant.A, 'Local Owner AllOutlets', 'owner', [
      I.outlet.A_SNP,
      I.outlet.A_KMG,
    ]);
    const localOwner: Who = { tenant: I.tenant.A, user: localId };

    expect(
      code(
        await x.call(localOwner, 'POST', '/iam/staff', {
          displayName: 'Escalated Owner',
          roleCode: 'owner',
          outlets: 'all',
        }),
      ),
    ).toEqual([403, 'FORBIDDEN']);
    expect(
      code(await x.call(localOwner, 'POST', '/iam/staff', kasir('Escalated Kasir', 'all'))),
    ).toEqual([403, 'FORBIDDEN']);
    expect(
      code(await x.call(localOwner, 'PATCH', `/iam/staff/${I.user.Sari}`, { outlets: 'all' })),
    ).toEqual([403, 'FORBIDDEN']);
    expect(
      code(await x.call(localOwner, 'PATCH', `/iam/staff/${Yudi}`, { displayName: 'Sentuh All' })),
    ).toEqual([403, 'FORBIDDEN']);

    // Dalam cakupan eksplisitnya tetap diperbolehkan.
    const ok = await x.call(
      localOwner,
      'POST',
      '/iam/staff',
      kasir('Kasir Lokal', [I.outlet.A_SNP, I.outlet.A_KMG]),
    );
    expect(ok.statusCode).toBe(201);

    // Manager dengan outlet_id NULL tetap ditolak memberi 'all' (hanya Owner).
    const allMgrId = uuidv7();
    await x.addStaff(allMgrId, I.tenant.A, 'All Manager', 'manager', []);
    const allMgr: Who = { tenant: I.tenant.A, user: allMgrId };
    expect(code(await x.call(allMgr, 'POST', '/iam/staff', kasir('Mgr All', 'all')))).toEqual([
      403,
      'FORBIDDEN',
    ]);

    // Owner tenant-wide sejati tetap bisa memberi 'all'.
    const createdAll = await x.call(rina, 'POST', '/iam/staff', kasir('Kasir Semua', 'all'));
    expect(createdAll.statusCode).toBe(201);
    expect(staffOf(createdAll).outlets).toBe('all');
  });
});

describe('QA-I007-03: kanonisasi urutan outlets pada audit & simpan', () => {
  it('POST & PATCH mengkanonisasi urutan outlets dan tidak mencatat diff palsu saat urutan dibalik', async () => {
    const sorted = [I.outlet.A_SNP, I.outlet.A_KMG].sort();
    const reversed = [...sorted].reverse();

    const created = await x.call(rina, 'POST', '/iam/staff', kasir('Urut Audit', reversed));
    expect(created.statusCode).toBe(201);
    const staff = staffOf(created);
    expect(staff.outlets).toEqual(sorted);

    const createAudits = (await auditsOf(x, 'iam.staff.create')).filter(
      (a) => a.entity_id === staff.id,
    );
    expect(createAudits).toHaveLength(1);
    expect(createAudits[0]?.after?.outlets).toEqual(sorted);

    // Ubah peran dengan himpunan outlet sama urutan terbalik → hanya roleCode di diff audit.
    const rolePatch = await x.call(rina, 'PATCH', `/iam/staff/${staff.id}`, {
      roleCode: 'barista',
      outlets: reversed,
    });
    expect(rolePatch.statusCode).toBe(200);
    const updAfterRole = (await auditsOf(x, 'iam.staff.update')).filter(
      (a) => a.entity_id === staff.id,
    );
    expect(updAfterRole).toHaveLength(1);
    expect(updAfterRole[0]?.before).toEqual({ roleCode: 'kasir' });
    expect(updAfterRole[0]?.after).toEqual({ roleCode: 'barista' });

    // PATCH hanya dengan urutan outlet dibalik → no-op tanpa baris audit baru.
    const noopPatch = await x.call(rina, 'PATCH', `/iam/staff/${staff.id}`, {
      outlets: reversed,
    });
    expect(noopPatch.statusCode).toBe(200);
    const updAfterNoop = (await auditsOf(x, 'iam.staff.update')).filter(
      (a) => a.entity_id === staff.id,
    );
    expect(updAfterNoop).toHaveLength(1);

    // Ubah outlets sungguhan (1 outlet → 2 outlet urutan terbalik) → audit after terurut kanonik.
    expect(
      (await x.call(rina, 'PATCH', `/iam/staff/${staff.id}`, { outlets: [I.outlet.A_SNP] }))
        .statusCode,
    ).toBe(200);
    expect(
      (await x.call(rina, 'PATCH', `/iam/staff/${staff.id}`, { outlets: reversed })).statusCode,
    ).toBe(200);
    const updFinal = (await auditsOf(x, 'iam.staff.update')).filter(
      (a) => a.entity_id === staff.id,
    );
    expect(updFinal).toHaveLength(3);
    expect(updFinal[2]?.before).toEqual({ outlets: [I.outlet.A_SNP] });
    expect(updFinal[2]?.after).toEqual({ outlets: sorted });
  });
});
