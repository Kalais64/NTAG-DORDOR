// CORE_IAM-007 AC1 (aktifkan lagi → NAME_TAKEN), AC2 (staff.escalation: ubah/PIN), AC4 (staff.outlet-activation,
// staff.tenant-isolation: ubah/PIN). HTTP lengkap, Postgres asli role app + RLS. Seed: E1 bagian 1 + Mila/Budi/Yudi.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uuidv7 } from '../src/platform/db/uuidv7.js';
import {
  Budi,
  I,
  Mila,
  auditsOf,
  code,
  kasir,
  mila,
  rina,
  staffOf,
  startStaffHarness,
} from './staff-support.js';
import type { StaffHarness } from './staff-support.js';

let x: StaffHarness;
beforeAll(async () => {
  x = await startStaffHarness();
});
afterAll(async () => {
  await x.stop();
});

const userRow = async (id: string) =>
  (
    await x.admin.query<Record<string, unknown>>(
      `select display_name, status, pin_hash, updated_at,
              (select json_agg(outlet_id order by outlet_id) from iam.user_outlet_role where user_id = u.id) as outlets
         from iam."user" u where id = $1`,
      [id],
    )
  ).rows[0];

describe('staff.update (AC1)', () => {
  it('aktifkan lagi staf yang namanya dipakai staf aktif → 409 NAME_TAKEN', async () => {
    const rudi = staffOf(await x.call(rina, 'POST', '/iam/staff', kasir('Rudi')));
    expect(
      (await x.call(rina, 'PATCH', `/iam/staff/${rudi.id}`, { status: 'disabled' })).statusCode,
    ).toBe(200);
    expect((await x.call(rina, 'POST', '/iam/staff', kasir('RUDI'))).statusCode).toBe(201);
    expect(
      code(await x.call(rina, 'PATCH', `/iam/staff/${rudi.id}`, { status: 'active' })),
    ).toEqual([409, 'NAME_TAKEN']);
  });
});

describe('staff.escalation (AC2)', () => {
  it('Manager SNP: ubah atau atur PIN Rina (Owner) → 403', async () => {
    for (const body of [{ displayName: 'Rina X' }, { status: 'disabled' }])
      expect(code(await x.call(mila, 'PATCH', `/iam/staff/${I.user.Rina}`, body))).toEqual([
        403,
        'FORBIDDEN',
      ]);
    expect(
      code(await x.call(mila, 'PUT', `/iam/staff/${I.user.Rina}/pin`, { pin: '482915' })),
    ).toEqual([403, 'FORBIDDEN']);
  });

  it('Budi (SNP+KMG): Manager SNP tidak bisa mengubah apa pun, Budi tetap; Owner → 200', async () => {
    const before = await userRow(Budi);
    for (const [method, url, body] of [
      ['PATCH', `/iam/staff/${Budi}`, { displayName: 'Budi X' }],
      ['PATCH', `/iam/staff/${Budi}`, { status: 'disabled' }],
      ['PATCH', `/iam/staff/${Budi}`, { outlets: [I.outlet.A_SNP] }],
      ['PUT', `/iam/staff/${Budi}/pin`, { pin: '482915' }],
    ] as const)
      expect(code(await x.call(mila, method, url, body))).toEqual([403, 'FORBIDDEN']);
    expect(await userRow(Budi)).toEqual(before);
    const res = await x.call(rina, 'PATCH', `/iam/staff/${Budi}`, { outlets: [I.outlet.A_SNP] });
    expect(res.statusCode).toBe(200);
    expect(staffOf(res).outlets).toEqual([I.outlet.A_SNP]);
    const [a] = (await auditsOf(x, 'iam.staff.update')).filter((r) => r.entity_id === Budi);
    expect(a?.before).toEqual({ outlets: [I.outlet.A_SNP, I.outlet.A_KMG].sort() });
    expect(a?.after).toEqual({ outlets: [I.outlet.A_SNP] });
  });

  it('Manager SNP: ubah atau atur PIN Joko (kasir khusus KMG) → 403, Joko tetap', async () => {
    const before = await userRow(I.user.Joko);
    for (const [method, url, body] of [
      ['PATCH', `/iam/staff/${I.user.Joko}`, { displayName: 'Joko X' }],
      ['PATCH', `/iam/staff/${I.user.Joko}`, { status: 'disabled' }],
      ['PATCH', `/iam/staff/${I.user.Joko}`, { outlets: [I.outlet.A_SNP] }],
      ['PUT', `/iam/staff/${I.user.Joko}/pin`, { pin: '482915' }],
    ] as const)
      expect(code(await x.call(mila, method, url, body))).toEqual([403, 'FORBIDDEN']);
    expect(await userRow(I.user.Joko)).toEqual(before);
  });

  // Tanpa penugasan = invarian rusak (lihat toStaff); Owner tetap bisa memulihkannya dengan memberi peran + outlet.
  it('staf tanpa penugasan: Manager ubah/atur PIN/beri outlet → 403; Owner beri peran + outlet → 200', async () => {
    const id = uuidv7();
    await x.admin.query(
      `insert into iam."user" (id, tenant_id, display_name) values ($1, $2, $3)`,
      [id, I.tenant.A, 'Tanpa Outlet'],
    );
    const before = await userRow(id);
    for (const [method, url, body] of [
      ['PATCH', `/iam/staff/${id}`, { displayName: 'Tanpa X' }],
      ['PATCH', `/iam/staff/${id}`, { status: 'disabled' }],
      ['PATCH', `/iam/staff/${id}`, { roleCode: 'kasir', outlets: [I.outlet.A_SNP] }],
      ['PUT', `/iam/staff/${id}/pin`, { pin: '482915' }],
    ] as const)
      expect(code(await x.call(mila, method, url, body))).toEqual([403, 'FORBIDDEN']);
    expect(await userRow(id)).toEqual(before);
    const res = await x.call(rina, 'PATCH', `/iam/staff/${id}`, {
      roleCode: 'kasir',
      outlets: [I.outlet.A_SNP],
    });
    expect(res.statusCode).toBe(200);
    expect(staffOf(res)).toMatchObject({ roleCode: 'kasir', outlets: [I.outlet.A_SNP] });
  });

  it('diri sendiri: peran/outlet/status → 403 SELF_CHANGE_FORBIDDEN; nama → 200', async () => {
    for (const body of [
      { roleCode: 'kasir' },
      { status: 'disabled' },
      { outlets: [I.outlet.A_SNP] },
    ])
      for (const [who, id] of [
        [mila, Mila],
        [rina, I.user.Rina.toUpperCase()],
      ] as const)
        expect(code(await x.call(who, 'PATCH', `/iam/staff/${id}`, body))).toEqual([
          403,
          'SELF_CHANGE_FORBIDDEN',
        ]);
    const res = await x.call(mila, 'PATCH', `/iam/staff/${Mila}`, { displayName: 'Mila S' });
    expect(staffOf(res)).toMatchObject({ displayName: 'Mila S', roleCode: 'manager' });
  });
});

describe('staff.outlet-activation (AC4)', () => {
  const outlet = async (code: string, paired: boolean) => {
    const id = uuidv7();
    await x.admin.query(
      `insert into iam.outlet (id, tenant_id, code, name, status, first_pos_paired_at)
       values ($1, $2, $3, $3, 'setup', ${paired ? 'now()' : 'null'})`,
      [id, I.tenant.A, code],
    );
    return id;
  };
  const status = async (id: string) =>
    (
      await x.admin.query<{ status: string }>('select status::text from iam.outlet where id = $1', [
        id,
      ])
    ).rows[0]?.status;

  it('setup + dipasangkan: kasir tanpa PIN / barista ber-PIN tetap setup; kasir ber-PIN → active + audit', async () => {
    // Owner "semua outlet" ber-PIN akan langsung memenuhi syarat: seperti Owner hasil provisioning, PIN-nya kosong dulu.
    await x.admin.query(`update iam."user" set pin_hash = null where id = $1`, [I.user.Rina]);
    const baru = await outlet('BARU', true);
    const belum = await outlet('BELUM', false);
    expect((await x.call(rina, 'POST', '/iam/staff', kasir('Ana', [baru]))).statusCode).toBe(201);
    const barista = { ...kasir('Ani', [baru], '482915'), roleCode: 'barista' };
    expect((await x.call(rina, 'POST', '/iam/staff', barista)).statusCode).toBe(201);
    expect(await status(baru)).toBe('setup');
    expect(
      (await x.call(rina, 'POST', '/iam/staff', kasir('Anto', [baru, belum], '482916'))).statusCode,
    ).toBe(201);
    expect([await status(baru), await status(belum)]).toEqual(['active', 'setup']);
    const acts = await auditsOf(x, 'outlet.activate');
    expect(acts).toEqual([
      expect.objectContaining({
        tenant_id: I.tenant.A,
        outlet_id: baru,
        entity_id: baru,
        before: { status: 'setup' },
        after: { status: 'active', trigger: 'iam.staff.create' },
      }),
    ]);
  });

  it('Owner mengatur PIN sendiri → outlet setup dipasangkan ikut aktif', async () => {
    const kopi = await outlet('KOPI', true);
    expect(
      (await x.call(rina, 'PUT', `/iam/staff/${I.user.Rina}/pin`, { pin: '482915' })).statusCode,
    ).toBe(204);
    expect(await status(kopi)).toBe('active');
  });
});

describe('staff.tenant-isolation (AC4)', () => {
  it('staf B → 404 (PATCH, PUT pin); outlet B di PATCH → 422; Dewi tetap', async () => {
    const dewi = `/iam/staff/${I.userB.Dewi}`;
    expect(code(await x.call(rina, 'PATCH', dewi, { displayName: 'Dewi X' }))).toEqual([
      404,
      'NOT_FOUND',
    ]);
    expect(code(await x.call(rina, 'PUT', `${dewi}/pin`, { pin: '482915' }))).toEqual([
      404,
      'NOT_FOUND',
    ]);
    expect(
      code(await x.call(rina, 'PATCH', `/iam/staff/${Budi}`, { outlets: [I.outlet.B_SNP] })),
    ).toEqual([422, 'OUTLET_NOT_FOUND']);
    const dewiRow = await x.admin.query(`select display_name from iam."user" where id = $1`, [
      I.userB.Dewi,
    ]);
    expect(dewiRow.rows).toEqual([{ display_name: 'Dewi' }]);
  });
});
