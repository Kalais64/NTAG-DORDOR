// Harness bersama CORE_CATALOG-002: app lengkap (Fastify inject, role app + RLS) di atas seed E1 bagian 1+2,
// token backoffice asli (Rina Owner A, Mila Manager SNP saja, Andi Owner B) + token POS Sari (A·SNP·K1).
import type { Readable } from 'node:stream';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

export const I = E1_IDS;
export const Mila = uuidv7();
export const BrandManager = uuidv7();

export interface Who {
  tenant: string;
  user: string;
}
export const rina: Who = { tenant: I.tenant.A, user: I.user.Rina };
export const mila: Who = { tenant: I.tenant.A, user: Mila };
export const brandManager: Who = { tenant: I.tenant.A, user: BrandManager };
export const andi: Who = { tenant: I.tenant.B, user: I.userB.Andi };

export interface Res {
  statusCode: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
  json(): unknown;
}
export const errCode = (res: Res) => [res.statusCode, ApiErrorSchema.parse(res.json()).code];

export interface CatalogCsvHarness {
  h: Harness;
  app: NestFastifyApplication;
  admin: pg.Client;
  get(who: Who, url: string): Promise<Res>;
  /** `Readable` = body di-stream tanpa header content-length (uji batas ukuran parser `text/csv`). */
  postCsv(
    who: Who,
    url: string,
    payload: string | Buffer | Readable,
    contentType?: string,
  ): Promise<Res>;
  posGet(url: string): Promise<Res>;
  asTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  versions(tenantId: string): Promise<Record<string, number>>;
  snapshots(
    tenantId: string,
  ): Promise<{ outlet_id: string; catalog_version: number; prices: unknown }[]>;
  events(tenantId: string): Promise<{ outlet_id: string; payload: unknown }[]>;
  audits(
    tenantId: string,
    action: string,
  ): Promise<{ entity_id: string; before: unknown; after: unknown }[]>;
  stop(): Promise<void>;
}

export async function startCatalogCsvHarness(): Promise<CatalogCsvHarness> {
  const h = await startHarness({ seed: false });
  const app = await createApp(appModule(testConfig(h.db.url('app'))), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  const admin = await h.db.connect('admin');
  const tokens = app.get(TokenService);

  const addUser = async (id: string, name: string, roleCode: string, outletId: string | null) => {
    await admin.query(`insert into iam."user" (id, tenant_id, display_name) values ($1, $2, $3)`, [
      id,
      I.tenant.A,
      name,
    ]);
    await admin.query(
      `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
         select platform.uuid_v7(), tenant_id, $2, id, $4 from iam.role
          where tenant_id = $1 and code = $3 and is_system`,
      [I.tenant.A, id, roleCode, outletId],
    );
  };
  await addUser(Mila, 'Mila', 'manager', I.outlet.A_SNP);
  await addUser(BrandManager, 'Budi Brand', 'manager', null);

  const fastify = app.getHttpAdapter().getInstance();
  const signBo = (who: Who) =>
    tokens.signBackofficeAccess({ sub: who.user, tid: who.tenant, aid: uuidv7() });

  return {
    h,
    app,
    admin,
    async get(who, url) {
      const bearer = await signBo(who);
      return fastify.inject({
        method: 'GET',
        url: `/api${url}`,
        headers: { authorization: `Bearer ${bearer}` },
      }) as Promise<Res>;
    },
    async postCsv(who, url, payload, contentType = 'text/csv; charset=utf-8') {
      const bearer = await signBo(who);
      return fastify.inject({
        method: 'POST',
        url: `/api${url}`,
        headers: { authorization: `Bearer ${bearer}`, 'content-type': contentType },
        payload,
      }) as Promise<Res>;
    },
    async posGet(url) {
      const { token: bearer } = await tokens.signAccess({
        sub: I.user.Sari,
        tid: I.tenant.A,
        oid: I.outlet.A_SNP,
        did: I.device.A_SNP_K1,
        ver: 1,
      });
      return fastify.inject({
        method: 'GET',
        url: `/api${url}`,
        headers: { authorization: `Bearer ${bearer}` },
      }) as Promise<Res>;
    },
    asTenant: (tenantId, fn) => h.tenantDb.withTenant(forSeed(tenantId), fn),
    async versions(tenantId) {
      const { rows } = await admin.query<{ outlet_id: string; version: number }>(
        'select outlet_id, version from catalog.catalog_version where tenant_id = $1',
        [tenantId],
      );
      return Object.fromEntries(rows.map((r) => [r.outlet_id, r.version]));
    },
    async snapshots(tenantId) {
      return (
        await admin.query<{ outlet_id: string; catalog_version: number; prices: unknown }>(
          'select outlet_id, catalog_version, prices from catalog.price_snapshot where tenant_id = $1 order by outlet_id, catalog_version',
          [tenantId],
        )
      ).rows;
    },
    async events(tenantId) {
      return (
        await admin.query<{ outlet_id: string; payload: unknown }>(
          `select outlet_id, payload from platform.outbox_event
            where tenant_id = $1 and type = 'CatalogChanged' and version = 1 order by outlet_id, id`,
          [tenantId],
        )
      ).rows;
    },
    async audits(tenantId, action) {
      return (
        await admin.query<{ entity_id: string; before: unknown; after: unknown }>(
          `select entity_id, before, after from platform.audit_log
            where tenant_id = $1 and action = $2 order by id`,
          [tenantId, action],
        )
      ).rows;
    },
    async stop() {
      await admin.end();
      await app.close();
      await h.stop();
    },
  };
}
