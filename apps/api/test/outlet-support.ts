// Harness test CORE_IAM-004: tenant + langganan ditulis superuser (baris sys_fn/migrator), CLI `outlet:create` lewat
// pool `app` asli (resolver autocommit + withTenant(forOperator)).
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import type { CliDeps } from '../src/cli.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { runCommand } from './provisioning-support.js';
import type { CliRun } from './provisioning-support.js';
import type { Harness } from './support.js';

export interface TenantOpts {
  quota?: number;
  status?: 'trial' | 'active' | 'suspended' | 'closed';
  subscription?: 'trial' | 'active' | 'past_due' | 'cancelled';
}

/** Tenant ber-kode `code` + satu langganan; mengembalikan id tenant. */
export async function makeTenant(
  admin: pg.Client,
  code: string,
  { quota = 1, status = 'trial', subscription = 'trial' }: TenantOpts = {},
): Promise<string> {
  const id = uuidv7();
  await admin.query(
    `insert into platform.tenant (id, code, name, status) values ($1, $2, $2, $3)`,
    [id, code, status],
  );
  await admin.query(
    `insert into platform.subscription (id, tenant_id, status, outlet_quota) values ($1, $2, $3, $4)`,
    [uuidv7(), id, subscription, quota],
  );
  return id;
}

/** Outlet langsung (superuser) untuk kondisi awal kuota/kode. */
export async function makeOutlet(
  admin: pg.Client,
  tenantId: string,
  code: string,
  status = 'setup',
): Promise<string> {
  const id = uuidv7();
  await admin.query(
    `insert into iam.outlet (id, tenant_id, code, name, status) values ($1, $2, $3, $3, $4)`,
    [id, tenantId, code, status],
  );
  return id;
}

export const cliDeps = (h: Harness): CliDeps => ({
  tenantDb: h.tenantDb,
  db: drizzle({ client: h.appPool }),
});

export function outletCli(h: Harness, args: Record<string, string>): Promise<CliRun> {
  return runCommand(cliDeps(h), 'outlet:create', args);
}

export const outletArgs = (
  tenantCode: string,
  code: string,
  extra: Record<string, string> = {},
) => ({
  'tenant-code': tenantCode,
  code,
  name: `Kopi ${code}`,
  note: 'onboarding',
  ...extra,
});

export async function rows<T = Record<string, unknown>>(
  admin: pg.Client,
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await admin.query(text, params)).rows as T[];
}
