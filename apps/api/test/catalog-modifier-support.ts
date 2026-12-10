// CORE_CATALOG-003 PR 2/2: pembangun masukan ModifierWriter + pembaca keadaan (superuser) untuk test integrasi.
import type { ModifierChanges, ModifierGroupInput, ModifierOptionInput } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';

import { ModifierWriter } from '../src/modules/core-catalog/application/modifier-writer.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import type { Harness } from './support.js';

export const I = E1_IDS;
/** Kode buatan server (CORE_CATALOG-002 format `sku`): `G`/`O` + 6 karakter base32. */
export const GROUP_CODE = /^G[A-Z2-7]{6}$/;
export const OPTION_CODE = /^O[A-Z2-7]{6}$/;

/** `code` null = opsi baru (kode dibuat server). */
export const opt = (
  code: string | null,
  name: string,
  priceDelta: number,
  patch: Partial<ModifierOptionInput> = {},
): ModifierOptionInput => ({
  ...(code === null ? {} : { code }),
  name,
  priceDelta: BigInt(priceDelta),
  isDefault: false,
  sortOrder: 0,
  status: 'active',
  ...patch,
});

/** `code` null = grup baru (kode dibuat server). */
export const group = (
  code: string | null,
  name: string,
  options: ModifierOptionInput[],
  patch: Partial<Omit<ModifierGroupInput, 'options'>> = {},
): ModifierGroupInput => ({
  ...(code === null ? {} : { code }),
  name,
  minSelect: 1,
  maxSelect: 1,
  maxQtyPerOption: 1,
  sortOrder: 0,
  options,
  ...patch,
});

/**
 * Grup Susu AC1: min 1, maks 1, Fresh Milk Rp0 default + Oat Milk +Rp8.000. Default: kode `susu`/`fresh`/`oat` (baris
 * yang di-seed `seedSusu`); `isNew` = tanpa kode (dibuat lewat ModifierWriter).
 */
export const susu = (patch: Partial<Omit<ModifierGroupInput, 'options'>> = {}, isNew = false) =>
  group(
    isNew ? null : 'susu',
    'Susu',
    [
      opt(isNew ? null : 'fresh', 'Fresh Milk', 0, { isDefault: true, sortOrder: 1 }),
      opt(isNew ? null : 'oat', 'Oat Milk', 8000, { sortOrder: 2 }),
    ],
    patch,
  );

type SeedOption = [
  code: string,
  name: string,
  delta: number,
  o?: { def?: boolean; status?: string; sort?: number },
];
/** Baris modifier berkode tetap (superuser), untuk test yang mengubah baris yang sudah ada. */
export async function seedGroup(
  admin: pg.Client,
  tenant: string,
  code: string,
  g: { min?: number; max?: number; qty?: number },
  options: SeedOption[],
  linkTo: string[] = [],
): Promise<string> {
  const id = uuidv7();
  await admin.query(
    `insert into catalog.modifier_group (id, tenant_id, code, name, min_select, max_select, max_qty_per_option)
     values ($1, $2, $3, $3, $4, $5, $6)`,
    [id, tenant, code, g.min ?? 1, g.max ?? 1, g.qty ?? 1],
  );
  for (const [oc, name, delta, o = {}] of options)
    await admin.query(
      `insert into catalog.modifier_option (id, tenant_id, group_id, code, name, price_delta, is_default, sort_order, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [uuidv7(), tenant, id, oc, name, delta, o.def ?? false, o.sort ?? 0, o.status ?? 'active'],
    );
  for (const productId of linkTo)
    await admin.query(
      `insert into catalog.product_modifier_group (id, tenant_id, product_id, group_id) values ($1, $2, $3, $4)`,
      [uuidv7(), tenant, productId, id],
    );
  return id;
}

/** Susu tenant A berkode `susu` (Fresh default kecuali `oatDefault`), ditautkan ke Aren Palm Latte. */
export const seedSusu = (admin: pg.Client, { oatDefault = false } = {}) =>
  seedGroup(
    admin,
    I.tenant.A,
    'susu',
    {},
    [
      ['fresh', 'Fresh Milk', 0, { def: !oatDefault, sort: 1 }],
      ['oat', 'Oat Milk', 8000, { def: oatDefault, sort: 2 }],
    ],
    [I.catalogA.arenLatte],
  );

export const changes = (
  groups: ModifierGroupInput[],
  links: ModifierChanges['links'] = [],
): ModifierChanges => ({ groups, links });

export const inTenant =
  (h: Harness, tenant: string) =>
  <T>(fn: (tx: Tx) => Promise<T>) =>
    h.tenantDb.withTenant(forSeed(tenant), fn);

export const applyAs = (h: Harness, tenant: string, c: ModifierChanges) =>
  inTenant(h, tenant)((tx) => ModifierWriter.apply(tx, c));

/** Jejak satu tenant (superuser): versi per outlet, jumlah snapshot, event CatalogChanged, audit katalog. */
export async function trail(admin: pg.Client, tenant: string) {
  const { rows } = await admin.query<{
    versions: Record<string, number> | null;
    snaps: number;
    events: number;
    audits: number;
  }>(
    `select (select json_object_agg(outlet_id, version) from catalog.catalog_version where tenant_id = $1) as versions,
            (select count(*)::int from catalog.price_snapshot where tenant_id = $1) as snaps,
            (select count(*)::int from platform.outbox_event where tenant_id = $1 and type = 'CatalogChanged') as events,
            (select count(*)::int from platform.audit_log where tenant_id = $1 and action like 'catalog.%') as audits`,
    [tenant],
  );
  return rows[0];
}

export async function audits(admin: pg.Client, tenant: string, action: string) {
  const { rows } = await admin.query<{ entity_id: string; before: unknown; after: unknown }>(
    `select entity_id, before, after from platform.audit_log
      where tenant_id = $1 and action = $2 order by id`,
    [tenant, action],
  );
  return rows;
}
