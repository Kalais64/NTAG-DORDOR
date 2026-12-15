// CORE_CATALOG-004 AC1 (HTTP `GET /pos/catalog` + modifierGroups), AC4–AC5 (`CoreCatalog.resolveModifiers`, isolasi
// tenant) + `CoreCatalog.currentVersion`. Postgres asli (role app, RLS); baris modifier di-seed superuser.
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ModifierIssueSchema, PosCatalogResponseSchema } from '@seduhin/contracts';
import type { ModifierSelection } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { appModule } from '../src/app.module.js';
import { CoreCatalog } from '../src/modules/core-catalog/index.js';
import type { ResolveModifiersLine } from '../src/modules/core-catalog/index.js';
import { TokenService } from '../src/platform/auth/index.js';
import { createApp } from '../src/platform/http/create-app.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { testConfig } from './auth-support.js';
import { inTenant, seedGroup } from './catalog-modifier-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const A = I.tenant.A;
const B = I.tenant.B;
let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;
const g: Record<string, string> = {};
const o: Record<string, string> = {};

const SARI = { tid: A, oid: I.outlet.A_SNP, did: I.device.A_SNP_K1, sub: I.user.Sari };
const DEWI = { tid: B, oid: I.outlet.B_SNP, did: I.deviceB.B_SNP_K1, sub: I.userB.Dewi };
type Catalog = z.input<typeof PosCatalogResponseSchema>;
async function catalogOf(w: typeof SARI): Promise<Catalog> {
  const { token } = await tokens.signAccess({ ...w, ver: 1 });
  const res = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: 'GET',
      url: '/api/pos/catalog',
      headers: { authorization: `Bearer ${token}` },
    });
  expect(res.statusCode).toBe(200);
  return res.json<Catalog>();
}
const sel = (...s: [string, number][]): ModifierSelection =>
  s.map(([optionId, qty]) => ({ optionId, qty }));
const resolve = (tenant: string, lines: ResolveModifiersLine[]) =>
  inTenant(h, tenant)((tx) => CoreCatalog.resolveModifiers(tx, lines));

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app'))), { corsOrigins: [], logger: false });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
  tokens = app.get(TokenService);
  const latte = [I.catalogA.arenLatte];
  // Disisipkan tidak urut: urutan tampil dari sort_order tautan (di-set di bawah), bukan urutan sisip.
  g.extra = await seedGroup(
    admin,
    A,
    'extra',
    { min: 0, max: 3, qty: 2 },
    [
      ['espresso', 'Espresso', 6000, { sort: 1 }],
      ['caramel', 'Caramel', 5000, { sort: 2 }],
    ],
    latte,
  );
  g.susu = await seedGroup(
    admin,
    A,
    'susu',
    {},
    [
      ['oat', 'Oat Milk', 8000, { sort: 2 }],
      ['fresh', 'Fresh Milk', 0, { sort: 1, def: true }],
      ['soy', 'Soy Milk', 7000, { sort: 0, status: 'archived' }],
    ],
    latte,
  );
  g.topping = await seedGroup(
    admin,
    A,
    'topping',
    { min: 0, max: 2 },
    [
      ['boba', 'Boba', 5000, { def: true, sort: 1 }],
      ['jelly', 'Jelly', 4000, { sort: 2 }],
      ['pudding', 'Pudding', 4000, { sort: 3 }],
    ],
    latte,
  );
  // Grup wajib tanpa opsi aktif: tidak dikirim ke POS dan tidak menuntut pilihan. Grup lepas: tidak ditautkan.
  await seedGroup(
    admin,
    A,
    'kosong',
    {},
    [['habis', 'Habis', 1000, { status: 'archived' }]],
    latte,
  );
  await seedGroup(admin, A, 'sirup', { min: 0 }, [['vanilla', 'Vanilla', 3000]]);
  await seedGroup(
    admin,
    B,
    'susu-b',
    {},
    [['oat-b', 'Oat Rahasia B', 9000]],
    [I.catalogB.americano],
  );
  for (const [id, sort] of [
    [g.susu, 0],
    [g.topping, 1],
    [g.extra, 2],
  ] as const)
    await admin.query(
      `update catalog.product_modifier_group set sort_order = $2 where group_id = $1`,
      [id, sort],
    );
  const { rows } = await admin.query<{ code: string; id: string }>(
    `select code, id from catalog.modifier_option`,
  );
  for (const r of rows) o[r.code] = r.id;
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

const opt = (code: string, name: string, priceDelta: number, isDefault = false) => ({
  id: o[code],
  name,
  priceDelta,
  isDefault,
});

describe('AC1 pos-catalog.modifiers', () => {
  it('Latte: Susu → Topping → Extra Shot dengan aturan & opsi aktif urut tampil; tanpa Soy/grup kosong/grup lepas', async () => {
    const body = await catalogOf(SARI);
    expect(PosCatalogResponseSchema.safeParse(body).success).toBe(true);
    expect(body.products[0]?.modifierGroups).toEqual([
      {
        id: g.susu,
        name: 'susu',
        minSelect: 1,
        maxSelect: 1,
        maxQtyPerOption: 1,
        options: [opt('fresh', 'Fresh Milk', 0, true), opt('oat', 'Oat Milk', 8000)],
      },
      {
        id: g.topping,
        name: 'topping',
        minSelect: 0,
        maxSelect: 2,
        maxQtyPerOption: 1,
        options: [
          opt('boba', 'Boba', 5000, true),
          opt('jelly', 'Jelly', 4000),
          opt('pudding', 'Pudding', 4000),
        ],
      },
      {
        id: g.extra,
        name: 'extra',
        minSelect: 0,
        maxSelect: 3,
        maxQtyPerOption: 2,
        options: [opt('espresso', 'Espresso', 6000), opt('caramel', 'Caramel', 5000)],
      },
    ]);
    const text = JSON.stringify(body);
    for (const code of ['soy', 'habis', 'vanilla', 'oat-b']) expect(text).not.toContain(o[code]);
  });

  it('produk tanpa tautan aktif → modifierGroups: []', async () => {
    await admin.query(
      `update catalog.product_modifier_group set status = 'archived' where tenant_id = $1`,
      [A],
    );
    try {
      expect((await catalogOf(SARI)).products[0]?.modifierGroups).toEqual([]);
    } finally {
      await admin.query(
        `update catalog.product_modifier_group set status = 'active' where tenant_id = $1`,
        [A],
      );
    }
  });
});

describe('AC1 pos-catalog.tenant-isolation', () => {
  it('perangkat B hanya menerima grup B; tidak ada ID/nama grup atau opsi A', async () => {
    const body = await catalogOf(DEWI);
    expect(body.products.map((p) => p.modifierGroups.map((x) => x.name))).toEqual([['susu-b']]);
    const text = JSON.stringify(body);
    for (const id of [...Object.values(g), o.fresh, o.oat, o.espresso])
      expect(text).not.toContain(id);
    expect(text).not.toContain('Oat Milk');
  });
});

describe('AC4 catalog-facade.resolve-modifiers', () => {
  it('pilihan sah → salinan nama & harga katalog urut tampil; modifiersTotal = Σ priceDelta × qty', async () => {
    const r = await resolve(A, [
      { variantId: I.catalogA.medium, modifiers: sel([o.espresso!, 2], [o.fresh!, 1]) },
      {
        variantId: I.catalogA.large,
        modifiers: sel([o.jelly!, 1], [o.oat!, 1], [o.espresso!, 1], [o.boba!, 1]),
      },
    ]);
    expect(r.issues).toEqual([]);
    const row = (
      code: string,
      group: string,
      optionName: string,
      groupName: string,
      d: bigint,
      qty: number,
    ) => ({
      optionId: o[code],
      groupId: g[group],
      optionName,
      groupName,
      priceDelta: d,
      qty,
    });
    expect(r.lines).toEqual([
      {
        modifiers: [
          row('fresh', 'susu', 'Fresh Milk', 'susu', 0n, 1),
          row('espresso', 'extra', 'Espresso', 'extra', 6000n, 2),
        ],
        modifiersTotal: 12_000n,
      },
      {
        modifiers: [
          row('oat', 'susu', 'Oat Milk', 'susu', 8000n, 1),
          row('boba', 'topping', 'Boba', 'topping', 5000n, 1),
          row('jelly', 'topping', 'Jelly', 'topping', 4000n, 1),
          row('espresso', 'extra', 'Espresso', 'extra', 6000n, 1),
        ],
        modifiersTotal: 23_000n,
      },
    ]);
  });

  it('Espresso ×3 → OPTION_QTY_ABOVE_MAX; 2+2 → ABOVE_MAX (4 > 3); Boba ×2 (maks 1) → OPTION_QTY_ABOVE_MAX', async () => {
    const line = (...s: [string, number][]) => ({
      variantId: I.catalogA.medium,
      modifiers: sel([o.fresh!, 1], ...s),
    });
    const r = await resolve(A, [
      line([o.espresso!, 3]),
      line([o.espresso!, 2], [o.caramel!, 2]),
      line([o.boba!, 2]),
    ]);
    expect(r.issues).toEqual([
      {
        line: 0,
        groupId: g.extra,
        optionId: o.espresso,
        reason: 'OPTION_QTY_ABOVE_MAX',
        selected: 3,
        max: 2,
      },
      { line: 1, groupId: g.extra, reason: 'ABOVE_MAX', selected: 4, max: 3 },
      {
        line: 2,
        groupId: g.topping,
        optionId: o.boba,
        reason: 'OPTION_QTY_ABOVE_MAX',
        selected: 2,
        max: 1,
      },
    ]);
  });

  it('baris tanpa pilihan untuk grup wajib → BELOW_MIN; grup wajib tanpa opsi aktif tidak dituntut', async () => {
    const r = await resolve(A, [{ variantId: I.catalogA.medium, modifiers: [] }]);
    expect(r.issues).toEqual([
      { line: 0, groupId: g.susu, reason: 'BELOW_MIN', selected: 0, min: 1 },
    ]);
    expect(r.lines).toEqual([{ modifiers: [], modifiersTotal: 0n }]);
  });
});

describe('AC5 catalog-facade.resolve-modifiers.isolation', () => {
  it('opsi arsip, grup tak ditautkan, opsi tenant B → 3× OPTION_UNAVAILABLE (optionId kiriman saja); default berbayar tidak ditambah', async () => {
    const r = await resolve(A, [
      {
        variantId: I.catalogA.medium,
        modifiers: sel([o.fresh!, 1], [o.soy!, 1], [o.vanilla!, 1], [o['oat-b']!, 1]),
      },
    ]);
    expect(r.issues).toEqual(
      ['soy', 'vanilla', 'oat-b'].map((c) => ({
        line: 0,
        optionId: o[c],
        reason: 'OPTION_UNAVAILABLE',
      })),
    );
    for (const issue of r.issues) expect(ModifierIssueSchema.safeParse(issue).success).toBe(true);
    expect(r.lines[0]?.modifiers.map((m) => m.optionId)).toEqual([o.fresh]);
    expect(r.lines[0]?.modifiersTotal).toBe(0n);
    const text = JSON.stringify(r, (_k, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v));
    for (const leak of ['Oat Rahasia B', '9000n', 'susu-b', 'Soy Milk', 'Vanilla'])
      expect(text).not.toContain(leak);
  });

  it('konteks B: varian & opsi A tidak terbaca → OPTION_UNAVAILABLE tanpa groupId A; varian A tanpa grup', async () => {
    const r = await resolve(B, [
      { variantId: I.catalogB.medium, modifiers: sel([o['oat-b']!, 1], [o.oat!, 1]) },
      { variantId: I.catalogA.medium, modifiers: sel([o.fresh!, 1]) },
    ]);
    expect(r.issues).toEqual([
      { line: 0, optionId: o.oat, reason: 'OPTION_UNAVAILABLE' },
      { line: 1, optionId: o.fresh, reason: 'OPTION_UNAVAILABLE' },
    ]);
    expect(r.lines[0]?.modifiers.map((m) => [m.optionName, m.priceDelta])).toEqual([
      ['Oat Rahasia B', 9000n],
    ]);
    expect(r.lines[1]).toEqual({ modifiers: [], modifiersTotal: 0n });
  });
});

describe('CoreCatalog.currentVersion', () => {
  it('outlet tenant → versi kini (≥1); outlet tenant lain / bukan UUID → 0', async () => {
    const { rows } = await admin.query<{ version: number }>(
      `select version from catalog.catalog_version where outlet_id = $1`,
      [I.outlet.A_SNP],
    );
    const v = await inTenant(
      h,
      A,
    )(async (tx) => [
      await CoreCatalog.currentVersion(tx, I.outlet.A_SNP),
      await CoreCatalog.currentVersion(tx, I.outlet.B_SNP),
      await CoreCatalog.currentVersion(tx, 'bukan-uuid'),
    ]);
    expect(v).toEqual([rows[0]?.version ?? 1, 0, 0]);
  });
});
