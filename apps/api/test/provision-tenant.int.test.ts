// PLATFORM-004 AC1–AC4 (+ seed E1 bagian 1). DB sendiri per file; batas provisioning dinaikkan ke 50 di fixture
// (rate-limit diuji terpisah di provision-tenant.rate-limit.int.test.ts dengan DB tanpa audit lain).
import {
  ProvisionTenantInputSchema,
  ProvisionTenantResultSchema,
  TenantProvisionedV1Schema,
} from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { verifyArgon2id } from '../src/platform/crypto/argon2id.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import {
  asSysFn,
  callFn,
  cli,
  count,
  seedE1Into,
  setMaxPerHour,
  validArgs,
} from './provisioning-support.js';
import { adminInsert, sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const A = E1_IDS.tenant.A;
const B = E1_IDS.tenant.B;
let h: Harness;
let admin: pg.Client;

/** Jumlah baris per tabel yang tidak boleh berubah saat penolakan. */
const GUARDED = [
  'platform.tenant',
  'platform.subscription',
  'platform.account',
  'platform.user_tenant_membership',
  'iam.role',
  'iam.role_permission',
  'iam."user"',
  'iam.user_outlet_role',
  'platform.outbox_event',
];
async function snapshot(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of GUARDED) out[t] = await count(admin, t);
  return out;
}
const audits = (tenantId: string, result: 'ok' | 'rejected') =>
  count(
    admin,
    `platform.audit_log where tenant_id = $1 and action = 'tenant.provision' and result = $2`,
    [tenantId, result],
  );

async function roleMatrix(tenantId: string): Promise<string[]> {
  const { rows } = await admin.query<{ x: string }>(
    `select r.code || '|' || r.name || '|' || r.is_system || '|' || r.manual_discount_limit_bp || '|' ||
            (select count(*) from iam.role_default_grant g where g.role_id = r.id) || '|' || coalesce(string_agg(p.permission, ',' order by p.permission), '') as x
       from iam.role r left join iam.role_permission p on p.role_id = r.id
      where r.tenant_id = $1 group by r.id order by r.code`,
    [tenantId],
  );
  return rows.map((r) => r.x);
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  await seedE1Into(h);
});
// Seed E1 mengembalikan setelan ke default (5/jam); file ini butuh 50 (lihat komentar atas).
beforeEach(() => setMaxPerHour(admin, 50));
afterAll(async () => {
  await h.stop();
});

describe('seed E1 bagian 1 (seed-e1)', () => {
  it('idempoten: jalan kedua menghasilkan jumlah baris yang sama; isi sesuai E1-seed.md', async () => {
    const tables = [...GUARDED, 'device.device', 'iam.outlet', 'platform.platform_setting'];
    const before: Record<string, number> = {};
    for (const t of tables) before[t] = await count(admin, t);
    await seedE1Into(h);
    for (const t of tables) expect({ t, n: await count(admin, t) }).toEqual({ t, n: before[t] });

    expect(before).toMatchObject({
      'platform.tenant': 2,
      'iam.outlet': 3,
      'iam."user"': 6,
      'iam.user_outlet_role': 6,
      'iam.role': 10,
      'device.device': 5,
    });
    const { rows: snp } = await admin.query<{ tenant_id: string }>(
      `select tenant_id from iam.outlet where code = 'SNP' order by tenant_id`,
    );
    expect(snp.map((r) => r.tenant_id)).toEqual([A, B]);
    const { rows: sari } = await admin.query<{ pin_hash: string }>(
      `select pin_hash from iam."user" where id = $1`,
      [E1_IDS.user.Sari],
    );
    expect(sari[0]?.pin_hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyArgon2id(sari[0]?.pin_hash ?? '', '111111')).toBe(true);
    const { rows: k9 } = await admin.query(
      `select status, token_version from device.device where id = $1`,
      [E1_IDS.deviceB.B_SNP_K9],
    );
    expect(k9).toEqual([{ status: 'revoked', token_version: 2 }]);
    expect(
      await count(admin, `iam.user_outlet_role where outlet_id is null and user_id = any($1)`, [
        [E1_IDS.user.Rina, E1_IDS.userB.Andi],
      ]),
    ).toBe(2);
    // Membuat SNP kedua di A ditolak (unik per tenant), B·SNP tetap ada.
    const dup = h.tenantDb.withTenant(forSeed(A), (tx) =>
      tx.execute(
        sql`insert into iam.outlet (id, tenant_id, code, name) values (${uuidv7()}, ${A}, 'SNP', 'x')`,
      ),
    );
    await expect(dup).rejects.toThrow();
  });
});

describe('provision-tenant.happy (AC1)', () => {
  it('tenant trial + langganan + akun baru + keanggotaan + peran identik seed + audit + event', async () => {
    const run = await cli(h.tenantDb, validArgs('KOPC', 'Baru@Contoh.id'));
    expect(run.exit).toBe(0);
    expect(run.stderr).toBe('');
    const res = ProvisionTenantResultSchema.parse(run.result);
    expect(res).toMatchObject({ ok: true, accountCreated: true });
    const pw = res.tempPassword ?? '';
    expect(pw.length).toBeGreaterThanOrEqual(16);
    expect(run.stdout.split(pw).length - 1).toBe(1); // dicetak tepat sekali
    const C = res.tenantId;

    const { rows: t } = await admin.query(
      `select code, name, status from platform.tenant where id = $1`,
      [C],
    );
    expect(t).toEqual([{ code: 'KOPC', name: 'Kopi KOPC', status: 'trial' }]);
    const { rows: sub } = await admin.query(
      `select status, outlet_quota from platform.subscription where tenant_id = $1`,
      [C],
    );
    expect(sub).toEqual([{ status: 'trial', outlet_quota: 1 }]);
    const { rows: acc } = await admin.query<{ id: string; hash: string; must: boolean }>(
      `select id, password_hash as hash, must_change_password as must from platform.account
        where email = 'baru@contoh.id'`,
    );
    expect(acc).toHaveLength(1);
    expect(acc[0]?.must).toBe(true);
    expect(await verifyArgon2id(acc[0]?.hash ?? '', pw)).toBe(true);
    const { rows: mem } = await admin.query(
      `select account_id, user_id, status from platform.user_tenant_membership where tenant_id = $1`,
      [C],
    );
    expect(mem).toEqual([{ account_id: acc[0]?.id, user_id: res.ownerUserId, status: 'active' }]);

    expect(await roleMatrix(C)).toEqual(await roleMatrix(A));
    expect(await roleMatrix(C)).toHaveLength(5);
    const { rows: owner } = await admin.query(
      `select r.code, u.outlet_id, x.account_id, x.display_name
         from iam.user_outlet_role u join iam.role r on r.id = u.role_id join iam."user" x on x.id = u.user_id
        where u.tenant_id = $1`,
      [C],
    );
    expect(owner).toEqual([
      { code: 'owner', outlet_id: null, account_id: acc[0]?.id, display_name: 'Citra' },
    ]);
    expect(await audits(C, 'ok')).toBe(1);
    const { rows: ev } = await admin.query<{ type: string; version: number; payload: unknown }>(
      `select type, version, payload from platform.outbox_event where tenant_id = $1`,
      [C],
    );
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ type: 'TenantProvisioned', version: 1 });
    expect(TenantProvisionedV1Schema.parse(ev[0]?.payload)).toMatchObject({
      tenantId: C,
      code: 'KOPC',
      ownerUserId: res.ownerUserId,
    });
  });
});

describe('provision-tenant.existing-account (AC2)', () => {
  it('email yang sudah punya akun di A dipakai ulang; hash tidak berubah; tanpa kata sandi tercetak', async () => {
    const accountId = uuidv7();
    await adminInsert(admin, 'platform.account', {
      id: accountId,
      email: 'rina@kota.id',
      password_hash: '$argon2id$lama',
    });
    await adminInsert(admin, 'platform.user_tenant_membership', {
      id: uuidv7(),
      tenant_id: A,
      account_id: accountId,
      user_id: E1_IDS.user.Rina,
      status: 'active',
    });
    const run = await cli(h.tenantDb, validArgs('KOPD', 'RINA@Kota.ID'));
    expect(run.exit).toBe(0);
    const res = ProvisionTenantResultSchema.parse(run.result);
    expect(res).toMatchObject({ ok: true, accountCreated: false });
    expect(res.tempPassword).toBeUndefined();
    expect(run.stdout).not.toContain('tempPassword');

    const { rows } = await admin.query(
      `select a.password_hash, m.tenant_id, m.status from platform.account a
         join platform.user_tenant_membership m on m.account_id = a.id where a.id = $1 order by m.tenant_id`,
      [accountId],
    );
    expect(rows).toEqual([
      { password_hash: '$argon2id$lama', tenant_id: A, status: 'active' },
      { password_hash: '$argon2id$lama', tenant_id: res.tenantId, status: 'active' },
    ]);
    expect(await count(admin, `platform.account where email = 'rina@kota.id'`)).toBe(1);
  });
});

describe('provision-tenant.tenant-isolation (AC3)', () => {
  it('(a) konteks A + p_tenant_id A → TENANT_CONFLICT, audit rejected tersimpan, data A/B tidak berubah', async () => {
    const before = await snapshot();
    const rejectedBefore = await audits(A, 'rejected');
    expect(await callFn(h.tenantDb, A, { tenantId: A, code: 'KOPX' })).toEqual({
      ok: false,
      code: 'TENANT_CONFLICT',
    });
    expect(await snapshot()).toEqual(before);
    expect(await audits(A, 'rejected')).toBe(rejectedBefore + 1);
  });

  it('(b) p_tenant_id ≠ konteks → TENANT_ID_MISMATCH', async () => {
    const before = await snapshot();
    const ctx = uuidv7();
    expect(await callFn(h.tenantDb, ctx, { tenantId: uuidv7(), code: 'KOPY' })).toEqual({
      ok: false,
      code: 'TENANT_ID_MISMATCH',
    });
    expect(await snapshot()).toEqual(before);
    expect(await audits(ctx, 'rejected')).toBe(1);
  });

  it('(c) kode milik B untuk tenant baru → TENANT_CONFLICT tanpa unique_violation', async () => {
    const before = await snapshot();
    const ctx = uuidv7();
    expect(await callFn(h.tenantDb, ctx, { tenantId: ctx, code: 'SINAR' })).toEqual({
      ok: false,
      code: 'TENANT_CONFLICT',
    });
    expect(await snapshot()).toEqual(before);
    expect(await audits(ctx, 'rejected')).toBe(1);
  });

  it('kode tenant kanonik huruf besar: CHECK menolak huruf kecil, UNIQUE menolak duplikat', async () => {
    const migrator = await h.db.connect('migrator');
    try {
      const insert = (code: string) =>
        migrator.query(
          `insert into platform.tenant (id, code, name, status) values ($1, $2, 'x', 'active')`,
          [uuidv7(), code],
        );
      expect(await sqlState(insert('sinar'))).toBe('23514');
      expect(await sqlState(insert('SINAR'))).toBe('23505');
    } finally {
      await migrator.end();
    }
  });

  it('sebagai sys_fn: audit hanya action tenant.provision + kolom action/occurred_at; tabel lain ditolak', async () => {
    await adminInsert(admin, 'platform.audit_log', {
      id: uuidv7(),
      tenant_id: A,
      action: 'pos.void',
      entity_type: 'order',
      entity_id: '1',
    });
    const seen = await asSysFn(admin, 'select action, occurred_at from platform.audit_log');
    const actions = new Set((seen.rows ?? []).map((r) => r.action));
    expect([...actions]).toEqual(['tenant.provision']);
    expect(seen.rows?.length).toBe(
      await count(admin, `platform.audit_log where action = 'tenant.provision'`),
    );

    const denied = [
      'select tenant_id from platform.audit_log',
      'select reason from platform.audit_log',
      'select id from iam."user"',
      'select id from iam.role',
      'select id from device.device',
      // CORE_IAM-005 (ADR-002 Adendum 3 butir 4, 7a): sys_fn kini boleh SELECT password_hash (hanya keluar lewat
      // account_login_lookup) dan tenant (name, status); kolom/aksi lain tetap ditolak.
      'select password_changed_at from platform.account',
      'select created_at from platform.account',
      `update platform.account set email = 'x@y.id'`,
      // CORE_IAM-006: token_version/password_hash kini boleh UPDATE (hanya lewat account_change_password; daftar kolom
      // eksak di provision-catalog.int.test); status/email/created_at tetap ditolak.
      `update platform.account set status = 'disabled'`,
      'update platform.account set created_at = now()',
      `update platform.tenant set name = 'x' where id = '${A}'`,
      // CORE_IAM-004: sys_fn kini boleh SELECT (id, code) tenant (resolver kode); kolom lain tetap ditolak.
      'select created_at from platform.tenant',
      'select id from platform.user_tenant_membership',
      'select id from platform.subscription',
    ];
    const { rows: pos } = await admin.query(
      `select to_regclass('pos."order"') is not null as present`,
    );
    if ((pos[0] as { present: boolean }).present) denied.push('select id from pos."order"');
    for (const q of denied)
      expect({ q, state: (await asSysFn(admin, q)).state }).toEqual({ q, state: '42501' });
    expect((await asSysFn(admin, 'select id, code from platform.tenant')).state).toBeUndefined();
  });

  it('setelah provisioning C: withTenant(C) tidak melihat A/B dan withTenant(A) tidak melihat C', async () => {
    const res = ProvisionTenantResultSchema.parse(
      (await cli(h.tenantDb, validArgs('KOPE'))).result,
    );
    const C = res.tenantId;
    const tables = [
      'platform.tenant',
      'platform.subscription',
      'platform.user_tenant_membership',
      'iam.role',
      'iam."user"',
    ];
    const seenBy = (ctx: string) =>
      h.tenantDb.withTenant(forSeed(ctx), async (tx) => {
        const ids = new Set<string>();
        for (const t of tables) {
          const col = t === 'platform.tenant' ? 'id' : 'tenant_id';
          const { rows } = await tx.execute<{ t: string }>(
            sql.raw(`select ${col}::text as t from ${t}`),
          );
          for (const r of rows) ids.add(r.t);
        }
        return [...ids];
      });
    expect(await seenBy(C)).toEqual([C]);
    expect(await seenBy(A)).toEqual([A]);
  });
});

describe('provision-tenant.rejections (AC4)', () => {
  it.each([
    ['email tidak valid', { 'owner-email': 'bukan-email' }],
    ['note kosong', { note: '   ' }],
  ])('%s → VALIDATION, exit 1, hanya audit rejected tersimpan', async (_n, override) => {
    const before = await snapshot();
    const run = await cli(h.tenantDb, { ...validArgs('KOPV'), ...override });
    expect(run.exit).toBe(1);
    const res = ProvisionTenantResultSchema.parse(run.result);
    expect(res).toMatchObject({ ok: false, code: 'VALIDATION', accountCreated: false });
    expect(await snapshot()).toEqual(before);
    expect(await audits(res.tenantId, 'rejected')).toBe(1);
  });

  it('argumen kurang / kunci asing → exit 2 tanpa menyentuh DB', async () => {
    const auditBefore = await count(admin, 'platform.audit_log');
    const noNote = validArgs('KOPW');
    delete noNote.note;
    expect((await cli(h.tenantDb, noNote)).exit).toBe(2);
    const forged = await cli(h.tenantDb, { ...validArgs('KOPW'), ['tenant-id' as 'note']: A });
    expect(forged.exit).toBe(2);
    expect(await count(admin, 'platform.audit_log')).toBe(auditBefore);
  });

  it('paritas aturan Zod (kontrak) dan validasi fungsi SQL', async () => {
    const samples = [
      { code: 'PAR1', ownerEmail: 'a.b+c@kopi.co.id' },
      { code: 'P', ownerEmail: 'ok@kopi.id' },
      { code: 'PAR-3', ownerEmail: 'ok@kopi.id' },
      { code: 'PAR4', ownerEmail: 'a..b@kopi.id' },
      { code: 'PAR5', ownerEmail: 'a@kopi' },
      { code: 'PAR6', ownerEmail: 'ok@kopi.id', note: 'x'.repeat(201) },
      { code: 'PAR7', ownerEmail: 'ok@kopi.id', name: 'n'.repeat(81) },
      { code: 'PAR8', ownerEmail: 'o_k@k-opi.id', name: 'n'.repeat(80), note: 'x'.repeat(200) },
    ];
    for (const s of samples) {
      const input = { name: 'Kopi', ownerName: 'Citra', note: 'uji', ...s };
      const zodOk = ProvisionTenantInputSchema.safeParse(input).success;
      const ctx = uuidv7();
      const r = await callFn(h.tenantDb, ctx, {
        tenantId: ctx,
        code: input.code,
        name: input.name,
        email: input.ownerEmail,
        note: input.note,
      });
      expect({ s, sqlOk: r.code !== 'VALIDATION' }).toEqual({ s, sqlOk: zodOk });
    }
  });
});
