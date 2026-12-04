// Seed test CORE_IAM-001 (subset E1-seed.md bagian 1) lewat withTenant(forSeed()), ID dari fixture kontrak.
// Bukan seed E1 resmi (milik PLATFORM-004 `db:seed:e1`); hanya data yang dibutuhkan AC1–AC4.
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';

import { device } from '../src/modules/core-device/infra/schema.js';
import {
  outlet,
  role,
  rolePermission,
  user,
  userOutletRole,
} from '../src/modules/core-iam/infra/schema.js';
import { hashArgon2id } from '../src/platform/crypto/argon2id.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import type { Harness } from './support.js';

const I = E1_IDS;
type Tz = 'Asia/Jakarta' | 'Asia/Makassar';
const E1_PERMS = ['shift.open', 'pos.order.create', 'pos.payment.cash'];
const ROLES: Record<string, string[]> = { owner: E1_PERMS, kasir: E1_PERMS, barista: [] };

interface TenantSeed {
  id: string;
  code: string;
  outlets: { id: string; code: string; name: string; timezone: Tz; dayCutoff: string }[];
  staff: { id: string; name: string; role: string; outletId: string | null; pin: string }[];
  devices: {
    id: string;
    outletId: string;
    code: string;
    status: 'active' | 'revoked';
    ver: number;
  }[];
}

export const IAM_SEED: Record<'A' | 'B', TenantSeed> = {
  A: {
    id: I.tenant.A,
    code: 'KOTA',
    outlets: [
      {
        id: I.outlet.A_SNP,
        code: 'SNP',
        name: 'Senopati',
        timezone: 'Asia/Jakarta',
        dayCutoff: '05:00',
      },
      {
        id: I.outlet.A_KMG,
        code: 'KMG',
        name: 'Kemang',
        timezone: 'Asia/Jakarta',
        dayCutoff: '04:00',
      },
    ],
    staff: [
      { id: I.user.Rina, name: 'Rina', role: 'owner', outletId: null, pin: '900001' },
      { id: I.user.Sari, name: 'Sari', role: 'kasir', outletId: I.outlet.A_SNP, pin: '111111' },
      { id: I.user.Bima, name: 'Bima', role: 'barista', outletId: I.outlet.A_SNP, pin: '222222' },
      { id: I.user.Joko, name: 'Joko', role: 'kasir', outletId: I.outlet.A_KMG, pin: '333333' },
    ],
    devices: [
      { id: I.device.A_SNP_K1, outletId: I.outlet.A_SNP, code: 'K1', status: 'active', ver: 1 },
      { id: I.device.A_SNP_K2, outletId: I.outlet.A_SNP, code: 'K2', status: 'active', ver: 1 },
      { id: I.device.A_KMG_K1, outletId: I.outlet.A_KMG, code: 'K1', status: 'active', ver: 1 },
    ],
  },
  B: {
    id: I.tenant.B,
    code: 'SINAR',
    outlets: [
      {
        id: I.outlet.B_SNP,
        code: 'SNP',
        name: 'Pettarani',
        timezone: 'Asia/Makassar',
        dayCutoff: '04:00',
      },
    ],
    staff: [
      { id: I.userB.Andi, name: 'Andi', role: 'owner', outletId: null, pin: '900002' },
      { id: I.userB.Dewi, name: 'Dewi', role: 'kasir', outletId: I.outlet.B_SNP, pin: '111111' },
    ],
    devices: [
      { id: I.deviceB.B_SNP_K1, outletId: I.outlet.B_SNP, code: 'K1', status: 'active', ver: 1 },
      { id: I.deviceB.B_SNP_K9, outletId: I.outlet.B_SNP, code: 'K9', status: 'revoked', ver: 2 },
    ],
  },
};

/** Tenant (role migrator) + data tenant (role app lewat withTenant(forSeed())). */
export async function seedIam(h: Harness, tenantDb: TenantDb): Promise<void> {
  const migrator = await h.db.connect('migrator');
  try {
    for (const t of Object.values(IAM_SEED)) {
      await migrator.query(
        `insert into platform.tenant (id, code, name, status) values ($1, $2, $2, 'active')`,
        [t.id, t.code],
      );
      const hashes = await Promise.all(t.staff.map((s) => hashArgon2id(s.pin)));
      await tenantDb.withTenant(forSeed(t.id), async (tx) => {
        await tx
          .insert(outlet)
          .values(t.outlets.map((o) => ({ ...o, tenantId: t.id, status: 'active' as const })));
        const roleIds: Record<string, string> = {};
        for (const [code, perms] of Object.entries(ROLES)) {
          const id = uuidv7();
          roleIds[code] = id;
          await tx.insert(role).values({ id, tenantId: t.id, code, name: code, isSystem: true });
          for (const permission of perms) {
            await tx.insert(rolePermission).values({ tenantId: t.id, roleId: id, permission });
          }
        }
        for (const [i, s] of t.staff.entries()) {
          await tx
            .insert(user)
            .values({ id: s.id, tenantId: t.id, displayName: s.name, pinHash: hashes[i] });
          await tx.insert(userOutletRole).values({
            tenantId: t.id,
            userId: s.id,
            roleId: roleIds[s.role] ?? '',
            outletId: s.outletId,
          });
        }
        for (const d of t.devices) {
          await tx.insert(device).values({
            id: d.id,
            tenantId: t.id,
            outletId: d.outletId,
            code: d.code,
            kind: 'pos',
            platform: 'android',
            status: d.status,
            tokenVersion: d.ver,
          });
        }
      });
    }
  } finally {
    await migrator.end();
  }
}
