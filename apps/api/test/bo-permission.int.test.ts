// CORE_IAM-010 AC1–AC5: `@PermissionScope` + `BackofficeAuthorizer` di AuthGuard kind backoffice yang asli (CORE_IAM-005)
// lewat HTTP (Fastify inject, app lengkap `appModule`, Postgres asli role app + RLS), access token backoffice asli.
import 'reflect-metadata';
import { Body, Controller, Get, HttpCode, Inject, Logger, Module, Post, Put } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, PERMISSION } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { appModule } from '../src/app.module.js';
import { CoreDeviceModule } from '../src/modules/core-device/index.js';
import { CoreIam } from '../src/modules/core-iam/index.js';
import {
  AuthSchemes,
  CurrentBackoffice,
  CurrentOutlet,
  PERMISSION_PORT,
  PermissionScope,
  RequiresPermission,
  TokenService,
  USER_STATUS_PORT,
} from '../src/platform/auth/index.js';
import type { BackofficePrincipal, ResolvedOutlet } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { ApiException } from '../src/platform/http/api-exception.js';
import { createApp } from '../src/platform/http/create-app.js';
import { RequiresModule } from '../src/platform/modules/index.js';
import { PlatformModule } from '../src/platform/platform.module.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const P = PERMISSION.iamPinUnlock; // bawaan Owner & Manager (pengganti `pos.settings.manage` yang belum terdaftar)
const Dodi = uuidv7(); // Manager SNP saja
const Eko = uuidv7(); // Kasir SNP + peran `unlocker` (hanya iam.pin.unlock) di KMG: izin tersebar
const Wati = uuidv7(); // Owner semua outlet, tetapi Kasir khusus KMG

@Controller('bo-probe')
@AuthSchemes('backoffice')
class ProbeController {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  @Put('outlets/:outletId/x')
  @RequiresPermission(P)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  outlet(@CurrentOutlet() o: ResolvedOutlet) {
    return { outletId: o.id };
  }

  @Put('outlets/:outletId/kds')
  @RequiresPermission(P)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  @RequiresModule('MOD_KDS')
  kds(@CurrentOutlet() o: ResolvedOutlet) {
    return { outletId: o.id };
  }

  @Get('catalog-x')
  @RequiresPermission(P)
  @PermissionScope({ scope: 'tenant' })
  tenant() {
    return { ok: true };
  }

  @Get('scattered')
  @RequiresPermission(P, PERMISSION.posOrderCreate)
  @PermissionScope({ scope: 'any_outlet' })
  scattered() {
    return { ok: true };
  }

  /** Use case benar: sasaran dipersempit lewat facade `CoreIam.permittedOutlets`. */
  @Post('staff')
  @HttpCode(200)
  @RequiresPermission(P)
  @PermissionScope({ scope: 'any_outlet' })
  async staff(@CurrentBackoffice() p: BackofficePrincipal, @Body() body: { outletId: string }) {
    const userId = p.userId ?? '';
    const permitted = await this.db.withTenant(p.ctx, (tx) =>
      CoreIam.permittedOutlets(tx, userId, P),
    );
    if (!permitted.includes(body.outletId))
      throw new ApiException('FORBIDDEN', 'Tidak berizin untuk aksi ini');
    return { permitted };
  }

  /** Use case SENGAJA salah (tanpa penyempitan): test penyempitan harus mendeteksinya. */
  @Post('staff-unsafe')
  @HttpCode(200)
  @RequiresPermission(P)
  @PermissionScope({ scope: 'any_outlet' })
  staffUnsafe() {
    return { ok: true };
  }

  @Get('no-scope')
  @RequiresPermission(P)
  noScope() {
    return { ok: true };
  }

  @Get('scope-only')
  @PermissionScope({ scope: 'tenant' })
  scopeOnly() {
    return { ok: true };
  }

  @Get('me')
  me() {
    return { ok: true };
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule {}

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;

interface Who {
  tenant: string;
  user: string;
}
const rina: Who = { tenant: I.tenant.A, user: I.user.Rina };
const dodi: Who = { tenant: I.tenant.A, user: Dodi };
const andi: Who = { tenant: I.tenant.B, user: I.userB.Andi };
/** Access token backoffice asli (`kind: backoffice`, tanpa outlet); `aid` tidak dipakai otorisasi izin. */
const backoffice = async (who: Who) =>
  `Bearer ${await tokens.signBackofficeAccess({ sub: who.user, tid: who.tenant, aid: uuidv7() })}`;
const call = async (
  who: Who | string,
  method: 'GET' | 'PUT' | 'POST',
  url: string,
  opts: { body?: object; headers?: Record<string, string> } = {},
) => {
  const authorization = typeof who === 'string' ? who : await backoffice(who);
  return app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url: `/api/bo-probe/${url}`,
      headers: { authorization, ...opts.headers },
      ...(opts.body ? { payload: opts.body } : {}),
    });
};
const status = async (...args: Parameters<typeof call>) => {
  const res = await call(...args);
  return res.statusCode === 200 ? [200] : [res.statusCode, ApiErrorSchema.parse(res.json()).code];
};
const setGrant = (role: string, permission: string, on: boolean) =>
  admin.query(
    on
      ? `insert into iam.role_permission (id, tenant_id, role_id, permission)
           select platform.uuid_v7(), tenant_id, id, $2 from iam.role where tenant_id = $1 and code = $3
         on conflict do nothing`
      : `delete from iam.role_permission p using iam.role r
          where r.id = p.role_id and r.tenant_id = $1 and p.permission = $2 and r.code = $3`,
    [I.tenant.A, permission, role],
  );
const assign = (userId: string, roleCode: string, outletId: string | null) =>
  admin.query(
    `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
       select platform.uuid_v7(), tenant_id, $2, id, $4 from iam.role where tenant_id = $1 and code = $3`,
    [I.tenant.A, userId, roleCode, outletId],
  );

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app')), { extraImports: [ProbeModule] }), {
    corsOrigins: [],
    logger: false,
  });
  tokens = app.get(TokenService);
  await seedIam(h, h.tenantDb);
  admin = await h.db.connect('admin');
  for (const [id, name] of [
    [Dodi, 'Dodi'],
    [Eko, 'Eko'],
    [Wati, 'Wati'],
  ] as const)
    await admin.query(`insert into iam.user (id, tenant_id, display_name) values ($1, $2, $3)`, [
      id,
      I.tenant.A,
      name,
    ]);
  await admin.query(
    `insert into iam.role (id, tenant_id, code, name) values (platform.uuid_v7(), $1, 'unlocker', 'Unlocker')`,
    [I.tenant.A],
  );
  await setGrant('unlocker', P, true);
  await assign(Dodi, 'manager', I.outlet.A_SNP);
  await assign(Eko, 'kasir', I.outlet.A_SNP);
  await assign(Eko, 'unlocker', I.outlet.A_KMG);
  await assign(Wati, 'owner', null);
  await assign(Wati, 'kasir', I.outlet.A_KMG);
  await admin.query(
    `insert into platform.outlet_module (id, tenant_id, outlet_id, module, enabled)
       values (platform.uuid_v7(), $1, $2, 'MOD_KDS', true)`,
    [I.tenant.A, I.outlet.A_SNP],
  );
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('bo-permission.outlet (AC1)', () => {
  it('Manager SNP: SNP 200, KMG 403; Owner semua outlet: KMG 200; pencabutan berlaku request berikutnya', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    expect(await status(dodi, 'PUT', `outlets/${I.outlet.A_SNP}/x`)).toEqual([200]);
    expect(await status(dodi, 'PUT', `outlets/${I.outlet.A_KMG}/x`)).toEqual([403, 'FORBIDDEN']);
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`^authz\\.denied user=${Dodi} perm=${P} outlet=${I.outlet.A_KMG} route=PUT `),
      ),
    );
    warn.mockRestore();
    expect(await status(rina, 'PUT', `outlets/${I.outlet.A_KMG}/x`)).toEqual([200]);
    await setGrant('manager', P, false);
    try {
      expect(await status(dodi, 'PUT', `outlets/${I.outlet.A_SNP}/x`)).toEqual([403, 'FORBIDDEN']);
    } finally {
      await setGrant('manager', P, true);
    }
    expect(await status(dodi, 'PUT', `outlets/${I.outlet.A_SNP}/x`)).toEqual([200]);
  });
});

describe('bo-permission.tenant-isolation (AC2)', () => {
  it('outlet tenant lain, uuid acak, atau bukan uuid → 404 identik', async () => {
    const bodies = [];
    for (const target of [I.outlet.B_SNP, uuidv7(), 'bukan-uuid']) {
      const res = await call(rina, 'PUT', `outlets/${target}/x`);
      expect(res.statusCode).toBe(404);
      bodies.push(res.body);
    }
    expect(new Set(bodies).size).toBe(1);
    expect(ApiErrorSchema.parse(JSON.parse(bodies[0] ?? '')).code).toBe('NOT_FOUND');
    // Owner tenant B tidak melihat outlet tenant A.
    expect(await status(andi, 'PUT', `outlets/${I.outlet.A_SNP}/x`)).toEqual([404, 'NOT_FOUND']);
    expect(await status(andi, 'PUT', `outlets/${I.outlet.B_SNP}/x`)).toEqual([200]);
  });

  it('outletId di body/query/header diabaikan; handler menerima ResolvedOutlet dari path', async () => {
    const decoy = {
      headers: { 'x-outlet-id': I.outlet.A_KMG },
      body: { outletId: I.outlet.A_KMG },
    };
    const ok = await call(
      dodi,
      'PUT',
      `outlets/${I.outlet.A_SNP}/x?outletId=${I.outlet.A_KMG}`,
      decoy,
    );
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ outletId: I.outlet.A_SNP });
    const lure = { headers: { 'x-outlet-id': I.outlet.A_SNP }, body: { outletId: I.outlet.A_SNP } };
    expect(
      await status(dodi, 'PUT', `outlets/${I.outlet.A_KMG}/x?outletId=${I.outlet.A_SNP}`, lure),
    ).toEqual([403, 'FORBIDDEN']);
  });
});

describe('bo-permission.scope (AC3)', () => {
  it('tenant: hanya penugasan semua outlet tanpa penyempitan per outlet', async () => {
    expect(await status(rina, 'GET', 'catalog-x')).toEqual([200]);
    expect(await status(dodi, 'GET', 'catalog-x')).toEqual([403, 'FORBIDDEN']);
    // Owner semua outlet tetapi Kasir khusus KMG: izin tenant tidak diturunkan.
    expect(await status({ tenant: I.tenant.A, user: Wati }, 'GET', 'catalog-x')).toEqual([
      403,
      'FORBIDDEN',
    ]);
  });

  it('any_outlet: izin di ≥1 outlet; tanpa izin di mana pun → 403; izin tersebar antar outlet → 403', async () => {
    expect(await status(dodi, 'POST', 'staff-unsafe')).toEqual([200]);
    expect(await status({ tenant: I.tenant.A, user: I.user.Bima }, 'POST', 'staff-unsafe')).toEqual(
      [403, 'FORBIDDEN'],
    );
    // Eko: pos.order.create di SNP, iam.pin.unlock di KMG → tidak ada outlet yang memegang keduanya.
    const eko = { tenant: I.tenant.A, user: Eko };
    expect(await status(eko, 'GET', 'scattered')).toEqual([403, 'FORBIDDEN']);
    expect(await status(dodi, 'GET', 'scattered')).toEqual([200]);
  });

  it('permittedOutlets: Dodi = [SNP]; Wati = [SNP] (KMG dipersempit Kasir); Rina = semua outlet', async () => {
    const permitted = (userId: string) =>
      h.tenantDb.withTenant(forSeed(I.tenant.A, { userId }), (tx) =>
        CoreIam.permittedOutlets(tx, userId, P),
      );
    expect(await permitted(Dodi)).toEqual([I.outlet.A_SNP]);
    expect(await permitted(Wati)).toEqual([I.outlet.A_SNP]);
    expect(await permitted(I.user.Rina)).toEqual([I.outlet.A_SNP, I.outlet.A_KMG].sort());
    expect(await permitted(I.user.Bima)).toEqual([]);
    await admin.query(`update iam.user set status = 'disabled' where id = $1`, [Dodi]);
    try {
      expect(await permitted(Dodi)).toEqual([]);
    } finally {
      await admin.query(`update iam.user set status = 'active' where id = $1`, [Dodi]);
    }
  });
});

describe('bo-permission.any-outlet-narrowing (AC3)', () => {
  const narrows = async (url: string) => {
    const body = (outletId: string) => ({ body: { outletId } });
    const own = await status(dodi, 'POST', url, body(I.outlet.A_SNP));
    const other = await status(dodi, 'POST', url, body(I.outlet.A_KMG));
    return own[0] === 200 && other[0] === 403 && other[1] === 'FORBIDDEN';
  };

  it('use case yang mempersempit lewat permittedOutlets menolak sasaran KMG', async () => {
    expect(await narrows('staff')).toBe(true);
  });

  it('route uji yang sengaja tidak mempersempit tertangkap pemeriksaan yang sama', async () => {
    expect(await narrows('staff-unsafe')).toBe(false);
  });
});

describe('bo-permission.module (AC4)', () => {
  it('MOD_KDS aktif di SNP saja: SNP 200, KMG 403 MODULE_INACTIVE (sebelum izin, walau Owner)', async () => {
    expect(await status(rina, 'PUT', `outlets/${I.outlet.A_SNP}/kds`)).toEqual([200]);
    expect(await status(rina, 'PUT', `outlets/${I.outlet.A_KMG}/kds`)).toEqual([
      403,
      'MODULE_INACTIVE',
    ]);
    // Joko (Kasir KMG, tanpa izin) juga MODULE_INACTIVE: modul dicek sebelum izin.
    const joko = { tenant: I.tenant.A, user: I.user.Joko };
    expect(await status(joko, 'PUT', `outlets/${I.outlet.A_KMG}/kds`)).toEqual([
      403,
      'MODULE_INACTIVE',
    ]);
  });
});

describe('bo-permission.fail-closed (AC5)', () => {
  it('@RequiresPermission tanpa cakupan → 403 walau Owner; cakupan tanpa izin → 403; tanpa izin → lolos', async () => {
    expect(await status(rina, 'GET', 'no-scope')).toEqual([403, 'FORBIDDEN']);
    expect(await status(rina, 'GET', 'scope-only')).toEqual([403, 'FORBIDDEN']);
    expect(await status(dodi, 'GET', 'me')).toEqual([200]);
  });

  it('token PIN / tanpa token ke route backoffice → 401 (bukan dievaluasi izinnya)', async () => {
    const pin = await tokens.signAccess({
      sub: I.user.Rina,
      tid: I.tenant.A,
      oid: I.outlet.A_SNP,
      did: I.device.A_SNP_K1,
      ver: 1,
    });
    const url = `outlets/${I.outlet.A_SNP}/x`;
    expect(await status(`Bearer ${pin.token}`, 'PUT', url)).toEqual([401, 'UNAUTHENTICATED']);
    expect(await status('', 'PUT', url)).toEqual([401, 'UNAUTHENTICATED']);
  });

  it('user nonaktif → 401 sebelum otorisasi (pemeriksaan status tetap pertama)', async () => {
    await admin.query(`update iam.user set status = 'disabled' where id = $1`, [Dodi]);
    try {
      expect(await status(dodi, 'PUT', `outlets/${I.outlet.A_SNP}/x`)).toEqual([
        401,
        'UNAUTHENTICATED',
      ]);
    } finally {
      await admin.query(`update iam.user set status = 'active' where id = $1`, [Dodi]);
    }
  });
});

describe('startup', () => {
  it('OUTLET_RESOLVER_PORT tidak terdaftar → app gagal start', async () => {
    @Module({
      providers: [
        { provide: USER_STATUS_PORT, useValue: {} },
        { provide: PERMISSION_PORT, useValue: {} },
      ],
      exports: [USER_STATUS_PORT, PERMISSION_PORT],
    })
    class NoResolverModule {}
    await expect(
      createApp(
        PlatformModule.forRoot(testConfig(h.db.url('app')), {
          imports: [CoreDeviceModule, NoResolverModule],
        }),
        { corsOrigins: [], logger: false },
      ),
    ).rejects.toThrow(/OUTLET_RESOLVER_PORT/);
  });
});
