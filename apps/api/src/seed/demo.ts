// Seed DEMO untuk uji lokal pemilik (`pnpm --filter @seduhin/api db:seed:demo [-- --tenant-code DEMO]`).
// Tenant & outlet dibuat lewat CLI operator (`provision:tenant` / `outlet:create`, ADR-002) bila belum ada, lalu
// katalog KOTA COFFEE, modifier, 5 staf (5 peran bawaan), perangkat POS, dan setelan pajak/shift/bayar diisi di satu
// transaksi `withTenant(forSeed(tenantId))` sebagai role `app`. Idempoten & terisolasi pada tenant sasaran.
// Pagar: tenant yang sudah ada hanya disentuh bila jejak provisioning-nya dari seed demo; NODE_ENV=production
// ditolak kecuali `allowDemo` (`--allow-demo`).
import { createHash } from 'node:crypto';

import {
  CreateOutletResultSchema,
  DEFAULT_PAYMENT_METHODS,
  DEFAULT_SHIFT_SETTINGS,
  ProvisionTenantArgsSchema,
  ProvisionTenantResultSchema,
} from '@seduhin/contracts';
import { eq, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

import { runCli } from '../cli.js';
import {
  category,
  modifierGroup,
  modifierOption,
  product,
  productModifierGroup,
  variant,
} from '../modules/core-catalog/infra/schema.js';
import { device } from '../modules/core-device/infra/schema.js';
import { syncSystemRoles } from '../modules/core-iam/index.js';
import { outlet, role, user } from '../modules/core-iam/infra/schema.js';
import { outletPaymentMethod, outletTaxSettings } from '../modules/core-pos/infra/schema.js';
import { outletShiftSettings } from '../modules/core-shift/infra/schema.js';
import { permissionRegistry } from '../permission-registry.js';
import { hashArgon2id } from '../platform/crypto/argon2id.js';
import { uuidv7 } from '../platform/db/uuidv7.js';
import { forSeed } from '../platform/tenancy/for-seed.js';
import { tenant } from '../platform/tenancy/schema.js';
import type { Db, TenantDb, Tx } from '../platform/tenancy/with-tenant.js';
import {
  DEMO_CATEGORIES,
  DEMO_DEFAULTS,
  DEMO_MODIFIER_GROUPS,
  DEMO_PRODUCTS,
  DEMO_SHIFT_OPENING_FLOAT,
  DEMO_PROVISION_NOTE,
  DEMO_TAX_SETTINGS,
  demoOwnerEmail,
  resolveDemoStaff,
} from './demo-data.js';
import type { ResolvedDemoStaff } from './demo-data.js';
import type { SeedDevice } from './device-tokens.js';

export interface SeedDemoOptions {
  migrator: Db;
  appDb: Db;
  tenantDb: TenantDb;
  tenantCode?: string;
  /** Wajib `true` agar seed berjalan saat `NODE_ENV=production` (flag CLI `--allow-demo`). */
  allowDemo?: boolean;
  /** Sumber `NODE_ENV` dan override PIN `SEED_DEMO_PIN_<KEY>`; default `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
}

export interface SeedDemoResult {
  tenantId: string;
  tenantCode: string;
  tenantCreated: boolean;
  outletId: string;
  outletCode: string;
  outletCreated: boolean;
  ownerEmail: string;
  ownerTempPassword?: string;
  device: SeedDevice;
  staff: readonly ResolvedDemoStaff[];
  counts: Record<
    | 'categories'
    | 'products'
    | 'variants'
    | 'modifierGroups'
    | 'modifierOptions'
    | 'productModifierLinks'
    | 'staff'
    | 'paymentMethods',
    number
  >;
}

const ACTIVE = 'active' as const;
const TAX_COLS = [
  'priceIncludesTax',
  'taxBp',
  'scBp',
  'scBase',
  'taxOnServiceCharge',
  'cashRoundingMode',
  'cashRoundingUnit',
] as const;
const SHIFT_COLS = [
  'defaultOpeningFloat',
  'cashVarianceTolerance',
  'cashOutApprovalLimit',
  'blindClose',
  'dayAutoCloseDelayMinutes',
] as const;
const PM_COLS = [
  'kind',
  'label',
  'provider',
  'credentialId',
  'isActive',
  'requiresReference',
  'qrisExpiryMinutes',
] as const;

/** UUID v5 deterministik per `(tenantId, key)` agar idempoten dan tidak pernah bentrok lintas tenant. */
export function demoUuid(tenantId: string, key: string): string {
  const b = createHash('sha256').update(`seduhin-demo:${tenantId}:${key}`).digest().subarray(0, 16);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x50;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** `SET kolom = excluded.kolom` + `IS DISTINCT FROM` agar baris hanya disentuh saat nilainya berubah. */
function restore<T extends object>(table: T, keys: readonly (keyof T & string)[]) {
  const set: Record<string, SQL> = { updatedAt: sql`now()` };
  const cur: SQL[] = [];
  const inc: SQL[] = [];
  for (const k of keys) {
    const col = table[k] as unknown as PgColumn;
    const ex = sql`excluded.${sql.identifier(col.name)}`;
    set[k] = ex;
    cur.push(sql`${col}`);
    inc.push(ex);
  }
  return {
    set,
    setWhere: sql`(${sql.join(cur, sql`, `)}) is distinct from (${sql.join(inc, sql`, `)})`,
  };
}

async function execCli(cmd: string, opts: Record<string, string>, db: Db, tenantDb: TenantDb) {
  const argv = [cmd, ...Object.entries(opts).flatMap(([k, v]) => [`--${k}`, v])];
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    argv,
    { db, tenantDb },
    {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    },
  );
  const payload = out.at(-1);
  if (code !== 0 || payload === undefined) {
    const detail = err.length > 0 ? err.join('; ') : (payload ?? '-');
    throw new Error(`CLI ${cmd} gagal (${String(code)}): ${detail}`);
  }
  return JSON.parse(payload) as unknown;
}

async function ensureTenantAndOutlet(
  opts: SeedDemoOptions,
  code: string,
  ownerEmail: string,
): Promise<{
  tenantId: string;
  tenantCreated: boolean;
  tempPassword?: string;
  ownerUserId: string;
  outletId: string;
  outletCreated: boolean;
}> {
  const [found] = await opts.migrator
    .select({ id: tenant.id })
    .from(tenant)
    .where(eq(tenant.code, code))
    .limit(1);
  let tenantId = found?.id;
  let tempPassword: string | undefined;
  const tenantCreated = tenantId === undefined;
  if (tenantId === undefined) {
    const raw = await execCli(
      'provision:tenant',
      {
        code,
        name: DEMO_DEFAULTS.tenantName,
        'owner-email': ownerEmail,
        'owner-name': DEMO_DEFAULTS.ownerName,
        note: DEMO_PROVISION_NOTE,
      },
      opts.appDb,
      opts.tenantDb,
    );
    const res = ProvisionTenantResultSchema.parse(raw);
    if (!res.ok) throw new Error(`provision:tenant ditolak: ${res.code ?? 'unknown'}`);
    tenantId = res.tenantId;
    tempPassword = res.tempPassword;
  }
  // Tenant yang sudah ada hanya boleh disentuh bila terbukti dibuat seed demo (sebelum outlet/data apa pun ditulis).
  const ownerUserId = await demoOwnerUserId(opts.tenantDb, tenantId, code);
  if (ownerUserId === undefined) {
    throw new Error(
      `tenant ${code} sudah ada dan bukan tenant demo (tanpa jejak provision:tenant seed demo); seed dibatalkan`,
    );
  }

  const o = DEMO_DEFAULTS.outlet;
  const existingOutlet = await opts.tenantDb.withTenant(forSeed(tenantId), async (tx) => {
    const [row] = await tx
      .select({ id: outlet.id })
      .from(outlet)
      .where(eq(outlet.code, o.code))
      .limit(1);
    return row?.id;
  });
  let outletId = existingOutlet;
  const outletCreated = outletId === undefined;
  if (outletId === undefined) {
    const raw = await execCli(
      'outlet:create',
      {
        'tenant-code': code,
        code: o.code,
        name: o.name,
        timezone: o.timezone,
        'day-cutoff': o.dayCutoff,
        'receipt-header': o.receiptHeader,
        'receipt-footer': o.receiptFooter,
        note: DEMO_PROVISION_NOTE,
      },
      opts.appDb,
      opts.tenantDb,
    );
    const res = CreateOutletResultSchema.parse(raw);
    if (!res.ok) throw new Error(`outlet:create ditolak: ${res.code}`);
    outletId = res.outletId;
  }
  return {
    tenantId,
    tenantCreated,
    ...(tempPassword === undefined ? {} : { tempPassword }),
    ownerUserId,
    outletId,
    outletCreated,
  };
}

/**
 * Penanda tenant demo: baris audit append-only `tenant.provision` (ditulis fungsi sys_fn) yang sukses dengan catatan
 * `DEMO_PROVISION_NOTE` untuk kode ini. Owner = keanggotaan akun dari provisioning itu. `platform.account` (email)
 * hanya terbaca sys_fn (FORCE RLS), jadi email owner tidak bisa dipakai sebagai penanda dari sini.
 */
async function demoOwnerUserId(tenantDb: TenantDb, tenantId: string, code: string) {
  return tenantDb.withTenant(forSeed(tenantId), async (tx) => {
    const { rows } = await tx.execute<{ user_id: string }>(sql`
      select m.user_id from platform.audit_log a
      join platform.user_tenant_membership m
        on m.tenant_id = a.tenant_id and m.account_id = (a.after ->> 'accountId')::uuid
      where a.action = 'tenant.provision' and a.result = 'ok' and a.entity_id = ${tenantId}
        and a.reason = ${DEMO_PROVISION_NOTE} and a.after ->> 'code' = ${code}
      order by a.id limit 1`);
    return rows[0]?.user_id;
  });
}

async function upsertStaff(
  tx: Tx,
  ids: { tenantId: string; outletId: string; ownerUserId: string },
  staff: readonly ResolvedDemoStaff[],
  hashes: ReadonlyMap<string, string>,
) {
  await syncSystemRoles(tx, permissionRegistry());
  const roleByCode = new Map(
    (
      await tx.select({ id: role.id, code: role.code }).from(role).where(eq(role.isSystem, true))
    ).map((r) => [r.code, r.id]),
  );
  const reset = {
    pinFailedCount: 0,
    pinLockedUntil: null,
    pinConsecutiveFailures: 0,
    pinBlockedAt: null,
    pinResetRequired: false,
    status: ACTIVE,
    updatedAt: sql`now()`,
  };

  for (const s of staff) {
    const roleId = roleByCode.get(s.role);
    if (roleId === undefined) throw new Error(`peran sistem tidak ditemukan: ${s.role}`);
    const pinHash = hashes.get(s.pin) ?? null;
    let userId: string;
    if (s.role === 'owner') {
      userId = ids.ownerUserId;
      await tx
        .update(user)
        .set({ displayName: s.name, pinHash, ...reset })
        .where(eq(user.id, userId));
    } else {
      // ID deterministik saja (tanpa cari per nama) agar tidak pernah mengambil alih user lain bernama sama.
      userId = demoUuid(ids.tenantId, `staff:${s.key}`);
      await tx
        .insert(user)
        .values({
          id: userId,
          tenantId: ids.tenantId,
          displayName: s.name,
          pinHash,
          status: ACTIVE,
        })
        .onConflictDoUpdate({
          target: user.id,
          set: {
            displayName: sql`excluded.display_name`,
            pinHash: sql`excluded.pin_hash`,
            ...reset,
          },
        });
    }
    const assigned = s.allOutlets ? null : ids.outletId;
    await tx.execute(sql`
      insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
      values (${uuidv7()}::uuid, ${ids.tenantId}::uuid, ${userId}::uuid, ${roleId}::uuid, ${assigned}::uuid)
      on conflict on constraint user_outlet_role_uq do update set role_id = excluded.role_id, updated_at = now()`);
  }
}

async function upsertCatalog(tx: Tx, tid: string): Promise<number> {
  const u = (k: string) => demoUuid(tid, k);
  await tx
    .insert(category)
    .values(
      DEMO_CATEGORIES.map((c) => ({
        id: u(`cat:${c.key}`),
        tenantId: tid,
        name: c.name,
        sortOrder: c.sortOrder,
        status: ACTIVE,
      })),
    )
    .onConflictDoUpdate({
      target: category.id,
      ...restore(category, ['name', 'sortOrder', 'status']),
    });

  await tx
    .insert(modifierGroup)
    .values(
      DEMO_MODIFIER_GROUPS.map((g) => ({
        id: u(`mg:${g.code}`),
        tenantId: tid,
        code: g.code,
        name: g.name,
        minSelect: g.minSelect,
        maxSelect: g.maxSelect,
        maxQtyPerOption: g.maxQtyPerOption,
        sortOrder: g.sortOrder,
        status: ACTIVE,
      })),
    )
    .onConflictDoUpdate({
      target: [modifierGroup.tenantId, modifierGroup.code],
      ...restore(modifierGroup, [
        'name',
        'minSelect',
        'maxSelect',
        'maxQtyPerOption',
        'sortOrder',
        'status',
      ]),
    });

  const gMap = new Map(
    (await tx.select({ id: modifierGroup.id, code: modifierGroup.code }).from(modifierGroup)).map(
      (g) => [g.code, g.id],
    ),
  );
  const gId = (code: string) => {
    const id = gMap.get(code);
    if (id === undefined) throw new Error(`modifier_group tidak ditemukan: ${code}`);
    return id;
  };

  await tx
    .insert(modifierOption)
    .values(
      DEMO_MODIFIER_GROUPS.flatMap((g) =>
        g.options.map((o) => ({
          id: u(`mo:${g.code}:${o.code}`),
          tenantId: tid,
          groupId: gId(g.code),
          ...o,
          status: ACTIVE,
        })),
      ),
    )
    .onConflictDoUpdate({
      target: [modifierOption.tenantId, modifierOption.groupId, modifierOption.code],
      ...restore(modifierOption, ['name', 'priceDelta', 'isDefault', 'sortOrder', 'status']),
    });

  await tx
    .insert(product)
    .values(
      DEMO_PRODUCTS.map((p) => ({
        id: u(`prod:${p.key}`),
        tenantId: tid,
        categoryId: u(`cat:${p.category}`),
        name: p.name,
        taxable: p.taxable,
        requiresPreparation: p.requiresPreparation,
        status: ACTIVE,
      })),
    )
    .onConflictDoUpdate({
      target: product.id,
      ...restore(product, ['categoryId', 'name', 'taxable', 'requiresPreparation', 'status']),
    });

  await tx
    .insert(variant)
    .values(
      DEMO_PRODUCTS.flatMap((p) =>
        p.variants.map((v) => ({
          id: u(`var:${p.key}:${v.suffix}`),
          tenantId: tid,
          productId: u(`prod:${p.key}`),
          sku: `${p.skuPrefix}-${v.suffix}`,
          name: v.name,
          basePrice: v.price,
          isDefault: v.isDefault,
          status: ACTIVE,
        })),
      ),
    )
    .onConflictDoUpdate({
      target: [variant.tenantId, variant.sku],
      ...restore(variant, ['productId', 'name', 'basePrice', 'isDefault', 'status']),
    });

  const links = DEMO_PRODUCTS.flatMap((p) =>
    p.modifierGroupCodes.map((code, i) => ({
      id: u(`pmg:${p.key}:${code}`),
      tenantId: tid,
      productId: u(`prod:${p.key}`),
      groupId: gId(code),
      sortOrder: i + 1,
      status: ACTIVE,
    })),
  );
  await tx
    .insert(productModifierGroup)
    .values(links)
    .onConflictDoUpdate({
      target: [
        productModifierGroup.tenantId,
        productModifierGroup.productId,
        productModifierGroup.groupId,
      ],
      ...restore(productModifierGroup, ['sortOrder', 'status']),
    });
  return links.length;
}

async function upsertOutletAndDevice(
  tx: Tx,
  tid: string,
  oid: string,
  code: string,
): Promise<SeedDevice> {
  const tax = restore(outletTaxSettings, TAX_COLS);
  await tx
    .insert(outletTaxSettings)
    .values({ tenantId: tid, outletId: oid, ...DEMO_TAX_SETTINGS })
    .onConflictDoUpdate({
      target: [outletTaxSettings.tenantId, outletTaxSettings.outletId],
      set: { ...tax.set, version: sql`${outletTaxSettings.version} + 1` },
      setWhere: tax.setWhere,
    });
  await tx
    .insert(outletShiftSettings)
    .values({
      tenantId: tid,
      outletId: oid,
      ...DEFAULT_SHIFT_SETTINGS,
      defaultOpeningFloat: DEMO_SHIFT_OPENING_FLOAT,
    })
    .onConflictDoUpdate({
      target: [outletShiftSettings.tenantId, outletShiftSettings.outletId],
      ...restore(outletShiftSettings, SHIFT_COLS),
    });
  await tx
    .insert(outletPaymentMethod)
    .values(
      DEFAULT_PAYMENT_METHODS.map((m) => ({
        id: demoUuid(tid, `pm:${oid}:${m.code}`),
        tenantId: tid,
        outletId: oid,
        ...m,
      })),
    )
    .onConflictDoUpdate({
      target: [
        outletPaymentMethod.tenantId,
        outletPaymentMethod.outletId,
        outletPaymentMethod.code,
      ],
      ...restore(outletPaymentMethod, PM_COLS),
    });
  await tx
    .update(outlet)
    .set({
      status: ACTIVE,
      firstPosPairedAt: sql`coalesce(${outlet.firstPosPairedAt}, now())`,
      updatedAt: sql`now()`,
    })
    .where(eq(outlet.id, oid));

  const d = DEMO_DEFAULTS.device;
  // last_receipt_seq tidak direset saat seed diulang agar nomor nota tetap unik.
  const [saved] = await tx
    .insert(device)
    .values({
      id: demoUuid(tid, `device:${DEMO_DEFAULTS.outlet.code}:${d.code}`),
      tenantId: tid,
      outletId: oid,
      code: d.code,
      kind: 'pos',
      platform: d.platform,
      status: ACTIVE,
      pairedAt: sql`now()`,
      tokenVersion: 1,
    })
    .onConflictDoUpdate({
      target: [device.tenantId, device.outletId, device.code],
      set: {
        kind: 'pos',
        platform: d.platform,
        status: ACTIVE,
        revokedAt: null,
        // Versi tidak pernah direset: perangkat aktif tetap; yang dicabut/pending naik +1 agar token lama mati.
        tokenVersion: sql`case when ${device.status} = 'active' and ${device.revokedAt} is null
          then ${device.tokenVersion} else ${device.tokenVersion} + 1 end`,
        updatedAt: sql`now()`,
      },
    })
    .returning({ id: device.id, tokenVersion: device.tokenVersion });
  if (!saved) throw new Error('gagal menyimpan perangkat POS demo');
  return {
    label: `${code}·${DEMO_DEFAULTS.outlet.code}·${d.code}`,
    tenantId: tid,
    outletId: oid,
    deviceId: saved.id,
    tokenVersion: saved.tokenVersion,
  };
}

export async function seedDemo(options: SeedDemoOptions): Promise<SeedDemoResult> {
  const tenantCode = ProvisionTenantArgsSchema.shape.code.parse(
    options.tenantCode ?? DEMO_DEFAULTS.tenantCode,
  );
  const env = options.env ?? process.env;
  if (env.NODE_ENV === 'production' && options.allowDemo !== true) {
    throw new Error('seed demo ditolak saat NODE_ENV=production tanpa --allow-demo');
  }
  const staff = resolveDemoStaff(env);
  const ownerEmail = demoOwnerEmail(tenantCode);
  const pinHashes = new Map<string, string>();
  for (const s of staff) if (!pinHashes.has(s.pin)) pinHashes.set(s.pin, await hashArgon2id(s.pin));

  const provisioned = await ensureTenantAndOutlet(options, tenantCode, ownerEmail);
  const { deviceSeed, links } = await options.tenantDb.withTenant(
    forSeed(provisioned.tenantId),
    async (tx) => {
      await upsertStaff(tx, provisioned, staff, pinHashes);
      const linkCount = await upsertCatalog(tx, provisioned.tenantId);
      const posDevice = await upsertOutletAndDevice(
        tx,
        provisioned.tenantId,
        provisioned.outletId,
        tenantCode,
      );
      return { deviceSeed: posDevice, links: linkCount };
    },
  );

  return {
    tenantId: provisioned.tenantId,
    tenantCode,
    tenantCreated: provisioned.tenantCreated,
    outletId: provisioned.outletId,
    outletCode: DEMO_DEFAULTS.outlet.code,
    outletCreated: provisioned.outletCreated,
    ownerEmail,
    ...(provisioned.tempPassword === undefined
      ? {}
      : { ownerTempPassword: provisioned.tempPassword }),
    device: deviceSeed,
    staff,
    counts: {
      categories: DEMO_CATEGORIES.length,
      products: DEMO_PRODUCTS.length,
      variants: DEMO_PRODUCTS.reduce((acc, p) => acc + p.variants.length, 0),
      modifierGroups: DEMO_MODIFIER_GROUPS.length,
      modifierOptions: DEMO_MODIFIER_GROUPS.reduce((acc, g) => acc + g.options.length, 0),
      productModifierLinks: links,
      staff: staff.length,
      paymentMethods: DEFAULT_PAYMENT_METHODS.length,
    },
  };
}
