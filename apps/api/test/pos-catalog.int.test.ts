// CORE_CATALOG-001 AC1–AC4 (HTTP, Fastify inject) + AC3 facade, Postgres asli (role app, RLS).
// Seed: CORE_IAM-001 (tenant, outlet, staf, perangkat) + E1 bagian 2 (katalog, pajak) = fixture kontrak E1_CATALOG.
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, PosCatalogResponseSchema } from '@seduhin/contracts';
import { E1_CATALOG, E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { appModule } from '../src/app.module.js';
import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import { category, product, variant } from '../src/modules/core-catalog/infra/schema.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;

interface Who {
  tid: string;
  oid: string;
  did: string;
  sub: string;
}
const SARI: Who = {
  tid: I.tenant.A,
  oid: I.outlet.A_SNP,
  did: I.device.A_SNP_K1,
  sub: I.user.Sari,
};
const JOKO: Who = {
  tid: I.tenant.A,
  oid: I.outlet.A_KMG,
  did: I.device.A_KMG_K1,
  sub: I.user.Joko,
};
const DEWI: Who = {
  tid: I.tenant.B,
  oid: I.outlet.B_SNP,
  did: I.deviceB.B_SNP_K1,
  sub: I.userB.Dewi,
};

const bearer = async (w: Who) => `Bearer ${(await tokens.signAccess({ ...w, ver: 1 })).token}`;
const getCatalog = (authorization?: string) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: 'GET',
      url: '/api/pos/catalog',
      headers: authorization === undefined ? {} : { authorization },
    });
const catalogOf = async (w: Who) => {
  const res = await getCatalog(await bearer(w));
  expect(res.statusCode).toBe(200);
  return res.json<z.input<typeof PosCatalogResponseSchema>>();
};
const setStatus = (table: string, id: string, status: 'active' | 'archived') =>
  admin.query(`update catalog.${table} set status = $2 where id = $1`, [id, status]);

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app'))), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
  tokens = app.get(TokenService);
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('AC1 pos-catalog.content', () => {
  it('Sari di A·SNP·K1 → menu A + setelan pajak A·SNP, persis fixture kontrak', async () => {
    const body = await catalogOf(SARI);
    expect(body).toEqual(E1_CATALOG.A_SNP);
    const d = z.decode(PosCatalogResponseSchema, body);
    expect(d.products[0]?.variants).toEqual([
      { id: I.catalogA.medium, name: 'Medium', price: 32_000n, isDefault: true },
      { id: I.catalogA.large, name: 'Large', price: 38_000n, isDefault: false },
    ]);
    expect(d.taxSettings).toEqual({
      priceIncludesTax: false,
      taxBp: 1000,
      scBp: 500,
      scBase: 'after_discount',
      taxOnServiceCharge: true,
      cashRoundingMode: 'down',
      cashRoundingUnit: 500,
      version: 1,
    });
  });

  it('urut kategori sort_order → nama; produk tanpa varian aktif dan kategori arsip tidak dikirim', async () => {
    const [z1, z2, arch, empty] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    const kosong = uuidv7();
    const tenantId = I.tenant.A;
    await h.tenantDb.withTenant(forSeed(tenantId), async (tx) => {
      await tx.insert(category).values([
        { id: z1, tenantId, name: 'Zaitun', sortOrder: 0 },
        { id: z2, tenantId, name: 'Avocado', sortOrder: 1 },
        { id: arch, tenantId, name: 'Lama', sortOrder: 0, status: 'archived' },
      ]);
      await tx.insert(product).values([
        { id: empty, tenantId, categoryId: z1, name: 'Tanpa Varian' },
        { id: kosong, tenantId, categoryId: arch, name: 'Di Kategori Arsip' },
      ]);
      await tx.insert(variant).values([
        {
          tenantId,
          productId: empty,
          sku: 'TV-1',
          name: 'Reg',
          basePrice: 1000n,
          status: 'archived',
        },
        { tenantId, productId: kosong, sku: 'KA-1', name: 'Reg', basePrice: 1000n },
      ]);
    });
    try {
      const body = await catalogOf(SARI);
      expect(body.categories.map((c) => c.name)).toEqual(['Zaitun', 'Avocado', 'Kopi']);
      expect(body.products.map((p) => p.id)).toEqual([I.catalogA.arenLatte]);
    } finally {
      await admin.query(`delete from catalog.variant where product_id in ($1, $2)`, [
        empty,
        kosong,
      ]);
      await admin.query(`delete from catalog.product where id in ($1, $2)`, [empty, kosong]);
      await admin.query(`delete from catalog.category where id in ($1, $2, $3)`, [z1, z2, arch]);
    }
  });
});

describe('AC2 pos-catalog.tenant-isolation', () => {
  it('perangkat B·SNP hanya menerima menu & setelan B; tidak ada ID A', async () => {
    const body = await catalogOf(DEWI);
    expect(body).toEqual(E1_CATALOG.B_SNP);
    const text = JSON.stringify(body);
    for (const id of [I.tenant.A, I.catalogA.kopi, I.catalogA.arenLatte, I.catalogA.medium])
      expect(text).not.toContain(id);
  });

  it('A·KMG menerima setelan default KMG, bukan SNP', async () => {
    expect(await catalogOf(JOKO)).toEqual(E1_CATALOG.A_KMG);
  });

  it('token dengan tid B tetapi oid/did A ditolak AuthGuard (perangkat tidak ada di tenant B)', async () => {
    const res = await getCatalog(await bearer({ ...SARI, tid: I.tenant.B }));
    expect(res.statusCode).toBe(401);
  });
});

describe('AC3 catalog-facade.variants-for-sale', () => {
  it('Large A diarsipkan → hilang dari menu; facade: Medium A ditemukan, missing = [Large A, Medium B]', async () => {
    await setStatus('variant', I.catalogA.large, 'archived');
    try {
      const body = await catalogOf(SARI);
      expect(body.products[0]?.variants.map((v) => v.id)).toEqual([I.catalogA.medium]);

      const r = await h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
        CoreCatalog.variantsForSale(tx, [I.catalogA.medium, I.catalogA.large, I.catalogB.medium]),
      );
      expect(r).toEqual({
        found: [
          {
            variantId: I.catalogA.medium,
            productId: I.catalogA.arenLatte,
            productName: 'Aren Palm Latte',
            variantName: 'Medium',
            price: 32_000n,
            taxable: true,
          },
        ],
        missing: [I.catalogA.large, I.catalogB.medium],
      });
    } finally {
      await setStatus('variant', I.catalogA.large, 'active');
    }
  });

  it('produk/kategori arsip → variannya missing; ID ganda sekali; bukan UUID → missing; kosong → kosong', async () => {
    const forA = (ids: string[]) =>
      h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) => CoreCatalog.variantsForSale(tx, ids));
    expect(await forA([])).toEqual({ found: [], missing: [] });
    const dup = await forA([I.catalogA.large, I.catalogA.large, 'bukan-uuid']);
    expect(dup.found.map((f) => f.variantId)).toEqual([I.catalogA.large]);
    expect(dup.missing).toEqual(['bukan-uuid']);

    for (const [table, id] of [
      ['product', I.catalogA.arenLatte],
      ['category', I.catalogA.kopi],
    ] as const) {
      await setStatus(table, id, 'archived');
      try {
        const r = await forA([I.catalogA.medium]);
        expect(r).toEqual({ found: [], missing: [I.catalogA.medium] });
        expect((await catalogOf(SARI)).products).toEqual([]);
      } finally {
        await setStatus(table, id, 'active');
      }
    }
  });

  it('posMenu tenant B lewat facade tidak memuat data A', async () => {
    const m = await h.tenantDb.withTenant(forSeed(I.tenant.B), (tx) => CoreCatalog.posMenu(tx));
    expect(m.categories.map((c) => c.id)).toEqual([I.catalogB.kopi]);
    expect(m.products.map((p) => p.id)).toEqual([I.catalogB.americano]);
  });
});

describe('AC4 pos-catalog.auth', () => {
  it('tanpa token, token perangkat (Device/Bearer), atau token rusak → 401 UNAUTHENTICATED', async () => {
    const device = await tokens.signDevice({
      typ: 'device',
      tid: SARI.tid,
      oid: SARI.oid,
      did: SARI.did,
      ver: 1,
    });
    for (const auth of [undefined, `Device ${device}`, `Bearer ${device}`, 'Bearer x.y.z']) {
      const res = await getCatalog(auth);
      expect(res.statusCode).toBe(401);
      expect(ApiErrorSchema.parse(res.json()).code).toBe('UNAUTHENTICATED');
    }
  });

  // CORE_POS-004: 500 INTERNAL diganti 409 OUTLET_NOT_READY (tetap gagal tertutup, tanpa nilai tebakan).
  it('outlet tanpa outlet_tax_settings → 409 OUTLET_NOT_READY (gagal tertutup, bukan default tebakan)', async () => {
    await admin.query(`delete from pos.outlet_tax_settings where outlet_id = $1`, [I.outlet.A_KMG]);
    const res = await getCatalog(await bearer(JOKO));
    expect(res.statusCode).toBe(409);
    expect(ApiErrorSchema.parse(res.json()).code).toBe('OUTLET_NOT_READY');
    await seedE1Part2(h.tenantDb); // ON CONFLICT DO NOTHING → baris KMG dibuat ulang
    expect(await catalogOf(JOKO)).toEqual(E1_CATALOG.A_KMG);
  });
});
