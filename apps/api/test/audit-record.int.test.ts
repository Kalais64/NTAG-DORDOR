// PLATFORM-011 AC1–AC4: audit.record di Postgres asli (role app, RLS).
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditError, REDACTED, audit } from '../src/platform/audit/index.js';
import type { AuditEntry } from '../src/platform/audit/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forProvisioning } from '../src/platform/provisioning/for-provisioning.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { TenantContext } from '../src/platform/tenancy/index.js';
import { A, B, sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;
const K1 = uuidv7();
const SARI = A.user;
const ctxA = () => forSeed(A.tenant, { outletId: A.outlet, userId: SARI, deviceId: K1 });
const locked = (entityId: string, extra: Partial<AuditEntry> = {}): AuditEntry => ({
  action: 'auth.pin_locked',
  entityType: 'iam.user',
  entityId,
  after: { lockedUntil: '2026-12-06T03:00:00.000Z', maxAttempts: 5 },
  ...extra,
});
const rec = (ctx: TenantContext, entry: AuditEntry, opts?: { outletId?: string }) =>
  h.tenantDb.withTenant(ctx, (tx) => audit.record(tx, entry, opts));

async function rows(entityId: string) {
  const r = await admin.query<Record<string, unknown>>(
    `select tenant_id, outlet_id, actor_user_id, actor_device_id, actor_label, action, result, entity_type,
            before, after, reason from platform.audit_log where entity_id = $1`,
    [entityId],
  );
  return r.rows;
}

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await admin.end();
  await h.stop();
});

describe('audit.record.context (AC1)', () => {
  it('kolom pelaku dari TenantContext; rollback → 0 baris', async () => {
    const id = uuidv7();
    const { auditId } = await rec(ctxA(), locked(id));
    expect(auditId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await rows(id)).toEqual([
      expect.objectContaining({
        tenant_id: A.tenant,
        outlet_id: A.outlet,
        actor_user_id: SARI,
        actor_device_id: K1,
        actor_label: null,
        result: 'ok',
        entity_type: 'iam.user',
      }),
    ]);

    const rolled = uuidv7();
    await expect(
      h.tenantDb.withTenant(ctxA(), async (tx) => {
        await audit.record(tx, locked(rolled));
        throw new Error('bisnis gagal');
      }),
    ).rejects.toThrow('bisnis gagal');
    expect(await rows(rolled)).toEqual([]);
  });
});

describe('audit.record.redaction (AC2)', () => {
  it('kunci rahasia tersimpan sebagai [redacted], lainnya utuh', async () => {
    const id = uuidv7();
    const after = {
      pin: '1',
      newPin: '2',
      pin_hash: 'h',
      refresh_token: 't',
      refreshTokens: ['t'],
      nested: { apiKey: 'x', api_key: 'y', clientSecret: 'z', note: 'ok' },
      pinStatus: 'locked',
      token_version: 3,
      shipping: 'x',
      opinion: 'y',
      hashtag: 'z',
    };
    await rec(ctxA(), locked(id, { after, before: { pinHash: 'old' } }));
    const [row] = await rows(id);
    expect(row?.before).toEqual({ pinHash: REDACTED });
    expect(row?.after).toEqual({
      ...after,
      pin: REDACTED,
      newPin: REDACTED,
      pin_hash: REDACTED,
      refresh_token: REDACTED,
      refreshTokens: REDACTED,
      nested: { apiKey: REDACTED, api_key: REDACTED, clientSecret: REDACTED, note: 'ok' },
    });
    expect(JSON.stringify(row)).not.toMatch(/"(h|t|old)"/);
  });
});

describe('audit.record.validation (AC2)', () => {
  it.each<[string, AuditEntry]>([
    ['action tak terdaftar', { ...locked('x'), action: 'auth.nope' as never }],
    [
      'action sys_fn',
      { ...locked('x'), action: 'tenant.provision' as never, entityType: 'tenant' },
    ],
    ['after wajib kosong', { action: 'auth.pin_locked', entityType: 'iam.user', entityId: 'x' }],
    ['entityType tidak cocok katalog', { ...locked('x'), entityType: 'iam.role' }],
    ['ukuran > 16 KB', locked('x', { after: { note: 'a'.repeat(16 * 1024) } })],
    ['kolom pelaku diselipkan', { ...locked('x'), ...({ actorLabel: 'platform-cli' } as object) }],
    ['tenantId diselipkan', { ...locked('x'), ...({ tenantId: B.tenant } as object) }],
  ])('%s → galat, transaksi bisnis gagal', async (_name, entry) => {
    const marker = uuidv7();
    await expect(
      h.tenantDb.withTenant(ctxA(), async (tx) => {
        await audit.record(tx, locked(marker)); // tulisan sebelumnya ikut batal
        await audit.record(tx, entry);
      }),
    ).rejects.toThrow(AuditError);
    expect(await rows(marker)).toEqual([]);
  });

  it('nilai non-polos: kelas/toJSON/Object.create diredaksi, bigint → string', async () => {
    class Staff {
      constructor(readonly pinHash: string) {}
    }
    const proto = Object.assign(Object.create({}) as object, { apiKey: 'k' });
    const id = uuidv7();
    await rec(
      ctxA(),
      locked(id, {
        after: {
          staff: new Staff('h'),
          viaToJson: { toJSON: () => ({ password: 'p' }) },
          proto,
          amount: 9_007_199_254_740_993n,
        },
      }),
    );
    expect((await rows(id))[0]?.after).toEqual({
      staff: { pinHash: REDACTED },
      viaToJson: { password: REDACTED },
      proto: { apiKey: REDACTED },
      amount: '9007199254740993',
    });
  });

  it('before/after tidak bisa diserialisasi → AuditError, transaksi gagal', async () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const marker = uuidv7();
    await expect(
      h.tenantDb.withTenant(ctxA(), async (tx) => {
        await audit.record(tx, locked(marker));
        await audit.record(tx, locked('x', { after: { loop } }));
      }),
    ).rejects.toThrow(AuditError);
    expect(await rows(marker)).toEqual([]);
  });

  it('tx di luar withTenant → galat', async () => {
    await expect(audit.record({} as never, locked('x'))).rejects.toThrow();
  });
});

describe('audit.record.tenant-isolation (AC3)', () => {
  it('tenant_id = konteks walau entityId milik B; B tidak melihat baris A', async () => {
    const id = B.user;
    await rec(ctxA(), locked(id));
    expect((await rows(id)).map((r) => r.tenant_id)).toEqual([A.tenant]);
    const seen = (t: string) =>
      h.tenantDb.withTenant(forSeed(t), async (tx) => {
        const r = await tx.execute<{ n: number }>(
          `select count(*)::int as n from platform.audit_log where entity_id = '${id}'`,
        );
        return r.rows[0]?.n;
      });
    expect(await seen(B.tenant)).toBe(0);
    expect(await seen(A.tenant)).toBe(1);
  });

  it('actor_label hanya dari sumber non-pengguna; konteks token/seed → null', async () => {
    const seedId = uuidv7();
    await rec(forSeed(A.tenant, { ...({ actorLabel: 'platform-cli' } as object) }), locked(seedId));
    expect((await rows(seedId))[0]?.actor_label).toBeNull();

    const cliId = uuidv7();
    const cli = forProvisioning();
    await rec(cli, locked(cliId));
    expect(await rows(cliId)).toEqual([
      expect.objectContaining({
        tenant_id: cli.tenantId,
        actor_label: 'platform-cli',
        outlet_id: null,
      }),
    ]);
  });

  it('app: UPDATE/DELETE/TRUNCATE baris sendiri ditolak (42501, bukan 0 baris)', async () => {
    const id = uuidv7();
    await rec(ctxA(), locked(id));
    for (const stmt of [
      `update platform.audit_log set reason = 'ubah' where entity_id = '${id}'`,
      `delete from platform.audit_log where entity_id = '${id}'`,
      'truncate platform.audit_log',
    ]) {
      expect(await sqlState(h.tenantDb.withTenant(ctxA(), (tx) => tx.execute(stmt)))).toBe('42501');
    }
    expect(await rows(id)).toHaveLength(1);
  });
});

describe('audit.record.outlet (AC3)', () => {
  it('konteks tanpa outlet + outletId → outlet_id terisi', async () => {
    const id = uuidv7();
    await rec(forSeed(A.tenant), locked(id), { outletId: A.outlet });
    expect((await rows(id))[0]?.outlet_id).toBe(A.outlet);
  });

  it('konteks ber-outlet + outletId sama → boleh; berbeda / bukan UUID → galat', async () => {
    const same = uuidv7();
    await rec(ctxA(), locked(same), { outletId: A.outlet });
    expect((await rows(same))[0]?.outlet_id).toBe(A.outlet);
    for (const outletId of [uuidv7(), 'KMG']) {
      const id = uuidv7();
      await expect(rec(ctxA(), locked(id), { outletId })).rejects.toThrow(AuditError);
      expect(await rows(id)).toEqual([]);
    }
  });
});
