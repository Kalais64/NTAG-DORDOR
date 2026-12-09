// Seed E1 bagian 1 (docs/stories/E1-seed.md): platform_setting, tenant (role migrator); outlet, peran & izin,
// staf ber-PIN, perangkat (role app lewat withTenant(forSeed())). Idempoten: jalan 2× = hasil sama.
// ID dari @seduhin/contracts/fixtures/e1 agar seed, test BE, dan mock FE konsisten. Data dev, bukan rahasia.
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';

import { syncSystemRoles } from '../modules/core-iam/index.js';
import type { SystemRoleCode } from '../modules/core-iam/index.js';
import { permissionRegistry } from '../permission-registry.js';
import { hashArgon2id } from '../platform/crypto/argon2id.js';
import { uuidv7 } from '../platform/db/uuidv7.js';
import { forSeed } from '../platform/tenancy/for-seed.js';
import type { Db, TenantDb, Tx } from '../platform/tenancy/with-tenant.js';
import type { SeedDevice } from './device-tokens.js';

export type E1TenantKey = 'A' | 'B';

/** Titik ekstensi seed bagian 2 (PLATFORM-002: setelan pajak & shift, metode bayar, katalog). Wajib idempoten. */
export interface E1SeedExtension {
  readonly name: string;
  seedTenant(tx: Tx, tenant: E1TenantKey): Promise<void>;
}

const I = E1_IDS;

/** ERD §5: nilai default katalog setelan platform. */
export const E1_PLATFORM_SETTINGS: Record<string, number | string> = {
  'auth.pin_max_attempts': 5,
  'auth.pin_lock_minutes': 15,
  'auth.pin_max_consecutive_failures': 10,
  'auth.pin_device_max_failures': 20,
  'auth.pos_refresh_idle_hours': 4,
  'auth.pos_session_max_hours': 16,
  'auth.refresh_reuse_grace_seconds': 30,
  'auth.offline_pin_window_hours': 24,
  'pairing.code_ttl_minutes': 10,
  'pairing.max_attempts': 5,
  'billing.past_due_grace_days': 7,
  'billing.suspended_pos_mode': 'finish_open_shift',
  'provisioning.max_per_hour': 5,
};

interface OutletSeed {
  id: string;
  code: string;
  name: string;
  timezone: 'Asia/Jakarta' | 'Asia/Makassar';
  dayCutoff: string;
}
interface StaffSeed {
  id: string;
  name: string;
  role: SystemRoleCode;
  outletId: string | null;
  pin: string;
}
interface DeviceSeed {
  id: string;
  outletId: string;
  code: string;
  platform: 'android' | 'ipad';
  status: 'active' | 'revoked';
  tokenVersion: number;
}
interface TenantSeed {
  id: string;
  code: string;
  name: string;
  outlets: OutletSeed[];
  staff: StaffSeed[];
  devices: DeviceSeed[];
}

const device = (id: string, outletId: string, code: string, platform: 'android' | 'ipad') => ({
  id,
  outletId,
  code,
  platform,
  status: 'active' as const,
  tokenVersion: 1,
});

export const E1_TENANTS: Record<E1TenantKey, TenantSeed> = {
  A: {
    id: I.tenant.A,
    code: 'KOTA',
    name: 'KOTA Coffee',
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
      device(I.device.A_SNP_K1, I.outlet.A_SNP, 'K1', 'android'),
      device(I.device.A_SNP_K2, I.outlet.A_SNP, 'K2', 'ipad'),
      device(I.device.A_KMG_K1, I.outlet.A_KMG, 'K1', 'android'),
    ],
  },
  B: {
    id: I.tenant.B,
    code: 'SINAR',
    name: 'Sinar Pagi Kopi',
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
      device(I.deviceB.B_SNP_K1, I.outlet.B_SNP, 'K1', 'android'),
      {
        ...device(I.deviceB.B_SNP_K9, I.outlet.B_SNP, 'K9', 'android'),
        status: 'revoked',
        tokenVersion: 2,
      },
    ],
  },
};

/** Perangkat seed E1 sebagai masukan `deviceTokenLines`; label `KOTA·SNP·K1`, perangkat dicabut diberi ` (revoked)`. */
export function e1SeedDevices(): SeedDevice[] {
  return Object.values(E1_TENANTS).flatMap((t) =>
    t.devices.map((d) => {
      const outletCode = t.outlets.find((o) => o.id === d.outletId)?.code ?? d.outletId;
      const status = d.status === 'active' ? '' : ` (${d.status})`;
      return {
        label: `${t.code}·${outletCode}·${d.code}${status}`,
        tenantId: t.id,
        outletId: d.outletId,
        deviceId: d.id,
        tokenVersion: d.tokenVersion,
      };
    }),
  );
}

async function seedPlatform(migrator: Db): Promise<void> {
  for (const [key, value] of Object.entries(E1_PLATFORM_SETTINGS)) {
    await migrator.execute(sql`
      insert into platform.platform_setting (key, value, updated_by)
      values (${key}, ${JSON.stringify(value)}::jsonb, 'seed-e1')
      on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`);
  }
  for (const t of Object.values(E1_TENANTS)) {
    await migrator.execute(sql`
      insert into platform.tenant (id, code, name, status) values (${t.id}, ${t.code}, ${t.name}, 'active')
      on conflict (id) do update set code = excluded.code, name = excluded.name, status = excluded.status,
        updated_at = now()`);
  }
}

async function seedTenant(tx: Tx, t: TenantSeed, pinHashes: Map<string, string>): Promise<void> {
  for (const o of t.outlets) {
    await tx.execute(sql`
      insert into iam.outlet (id, tenant_id, code, name, timezone, day_cutoff, status, first_pos_paired_at)
      values (${o.id}, ${t.id}, ${o.code}, ${o.name}, ${o.timezone}, ${o.dayCutoff}, 'active', now())
      on conflict (id) do update set code = excluded.code, name = excluded.name, timezone = excluded.timezone,
        day_cutoff = excluded.day_cutoff, status = excluded.status, updated_at = now()`);
  }
  await syncSystemRoles(tx, permissionRegistry());
  for (const s of t.staff) {
    await tx.execute(sql`
      insert into iam."user" (id, tenant_id, display_name, pin_hash, status)
      values (${s.id}, ${t.id}, ${s.name}, ${pinHashes.get(s.pin)}, 'active')
      on conflict (id) do update set display_name = excluded.display_name, pin_hash = excluded.pin_hash,
        pin_failed_count = 0, pin_locked_until = null, pin_consecutive_failures = 0, pin_blocked_at = null,
        status = 'active', updated_at = now()`);
    await tx.execute(sql`
      insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
      select ${uuidv7()}::uuid, ${t.id}::uuid, ${s.id}::uuid, r.id, ${s.outletId}::uuid
        from iam.role r where r.code = ${s.role} and r.is_system
      on conflict on constraint user_outlet_role_uq do update set role_id = excluded.role_id, updated_at = now()`);
  }
  for (const d of t.devices) {
    // last_receipt_seq tidak direset saat seed diulang (nomor nota yang sudah terbit tetap unik).
    await tx.execute(sql`
      insert into device.device as d (id, tenant_id, outlet_id, code, kind, platform, status, paired_at, revoked_at,
                                 token_version)
      values (${d.id}, ${t.id}, ${d.outletId}, ${d.code}, 'pos', ${d.platform}, ${d.status}, now(),
              ${d.status === 'revoked' ? sql`now()` : null}, ${d.tokenVersion})
      on conflict (id) do update set outlet_id = excluded.outlet_id, code = excluded.code, kind = excluded.kind,
        platform = excluded.platform, status = excluded.status,
        revoked_at = case when excluded.status = 'revoked' then coalesce(d.revoked_at, now()) end,
        token_version = excluded.token_version, updated_at = now()`);
  }
}

export interface SeedE1Options {
  /** Koneksi role `migrator` (baris level platform). */
  migrator: Db;
  /** `TenantDb` di atas koneksi role `app` (data tenant, lewat RLS). */
  tenantDb: TenantDb;
  extensions?: readonly E1SeedExtension[];
}

export async function seedE1({
  migrator,
  tenantDb,
  extensions = [],
}: SeedE1Options): Promise<void> {
  const pins = new Set(Object.values(E1_TENANTS).flatMap((t) => t.staff.map((s) => s.pin)));
  const pinHashes = new Map<string, string>();
  for (const pin of pins) pinHashes.set(pin, await hashArgon2id(pin));

  await seedPlatform(migrator);
  for (const [key, t] of Object.entries(E1_TENANTS) as [E1TenantKey, TenantSeed][]) {
    await tenantDb.withTenant(forSeed(t.id), async (tx) => {
      await seedTenant(tx, t, pinHashes);
      for (const ext of extensions) await ext.seedTenant(tx, key);
    });
  }
}
