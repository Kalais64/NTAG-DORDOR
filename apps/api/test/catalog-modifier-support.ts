// CORE_CATALOG-003 PR 2/2: pembangun masukan ModifierWriter + pembaca keadaan (superuser) untuk test integrasi.
import type { ModifierChanges, ModifierGroupInput, ModifierOptionInput } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';

import { ModifierWriter } from '../src/modules/core-catalog/application/modifier-writer.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import type { Harness } from './support.js';

export const I = E1_IDS;

export const opt = (
  code: string,
  name: string,
  priceDelta: number,
  patch: Partial<ModifierOptionInput> = {},
): ModifierOptionInput => ({
  code,
  name,
  priceDelta: BigInt(priceDelta),
  isDefault: false,
  sortOrder: 0,
  status: 'active',
  ...patch,
});

export const group = (
  code: string,
  name: string,
  options: ModifierOptionInput[],
  patch: Partial<Omit<ModifierGroupInput, 'options'>> = {},
): ModifierGroupInput => ({
  code,
  name,
  minSelect: 1,
  maxSelect: 1,
  maxQtyPerOption: 1,
  sortOrder: 0,
  options,
  ...patch,
});

/** Grup Susu AC1: min 1, maks 1, Fresh Milk Rp0 default + Oat Milk +Rp8.000. */
export const susu = (patch: Partial<Omit<ModifierGroupInput, 'options'>> = {}) =>
  group(
    'susu',
    'Susu',
    [
      opt('fresh', 'Fresh Milk', 0, { isDefault: true, sortOrder: 1 }),
      opt('oat', 'Oat Milk', 8000, { sortOrder: 2 }),
    ],
    patch,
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

/** Data awal lewat ModifierWriter (di beforeAll); galat → lempar. */
export async function seedModifiers(h: Harness, tenant: string, c: ModifierChanges): Promise<void> {
  const res = await applyAs(h, tenant, c);
  if (!res.changed) throw new Error(`seed modifier gagal: ${JSON.stringify(res.errors)}`);
}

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
