// CORE_IAM-006: skema `anonymous` di AuthGuard lewat HTTP (Fastify inject, Postgres asli role app + RLS). Tanpa header
// `Authorization` → lolos TANPA principal/konteks tenant; header ada tapi tidak sah → 401 (tidak jatuh ke anonim);
// `anonymous` + `@RequiresPermission` = salah konfigurasi → 403 `FORBIDDEN` (fail closed), dengan atau tanpa header.
import { Controller, Get, Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, PERMISSION } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import {
  AuthSchemes,
  CurrentAuth,
  CurrentBackoffice,
  RequiresPermission,
  TokenService,
} from '../src/platform/auth/index.js';
import type { AuthPrincipal, BackofficePrincipal } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

@Controller('test-anon')
class AnonProbeController {
  @Get('only')
  @AuthSchemes('anonymous')
  only(
    @CurrentAuth(true) a: AuthPrincipal | undefined,
    @CurrentBackoffice(true) b: BackofficePrincipal | undefined,
  ) {
    return { principal: a !== undefined || b !== undefined };
  }

  @Get('or-backoffice')
  @AuthSchemes('backoffice', 'anonymous')
  orBackoffice(@CurrentBackoffice(true) p: BackofficePrincipal | undefined) {
    return { tenantId: p?.tenantId ?? null };
  }

  @Get('perm')
  @AuthSchemes('anonymous')
  @RequiresPermission(PERMISSION.iamPinUnlock)
  perm() {
    return { ok: true };
  }

  @Get('perm-backoffice')
  @AuthSchemes('backoffice', 'anonymous')
  @RequiresPermission(PERMISSION.iamPinUnlock)
  permBackoffice() {
    return { ok: true };
  }
}
@Module({ controllers: [AnonProbeController] })
class AnonProbeModule {}

const I = E1_IDS;
let h: Harness;
let app: NestFastifyApplication;
let tokens: TokenService;

const get = async (url: string, authorization?: string): Promise<unknown[]> => {
  const res = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: 'GET',
      url: `/api/test-anon/${url}`,
      headers: authorization === undefined ? {} : { authorization },
    });
  return res.statusCode === 200
    ? [200, res.json<unknown>()]
    : [res.statusCode, ApiErrorSchema.parse(res.json()).code];
};
const backoffice = async () =>
  `Bearer ${await tokens.signBackofficeAccess({ sub: I.user.Rina, tid: I.tenant.A, aid: uuidv7() })}`;
const pinBearer = async () =>
  `Bearer ${(await tokens.signAccess({ sub: I.user.Rina, tid: I.tenant.A, oid: I.outlet.A_SNP, did: I.device.A_SNP_K1, ver: 1 })).token}`;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(
    appModule(testConfig(h.db.url('app')), { extraImports: [AnonProbeModule] }),
    { corsOrigins: [], logger: false },
  );
  await seedIam(h, h.tenantDb);
  tokens = app.get(TokenService);
});
afterAll(async () => {
  await app.close();
  await h.stop();
});

describe('AuthGuard skema anonymous (CORE_IAM-006)', () => {
  it('tanpa Authorization → lolos tanpa principal; header apa pun yang tidak sah → 401 (tidak jatuh ke anonim)', async () => {
    expect(await get('only')).toEqual([200, { principal: false }]);
    for (const bad of ['', 'Bearer', 'Bearer x.y.z', 'Basic dXNlcjpwdw==', 'Bearer a b'])
      expect(await get('only', bad)).toEqual([401, 'UNAUTHENTICATED']);
    // Token sah skema lain yang tidak diizinkan route anonim-saja → 401, bukan lolos anonim.
    expect(await get('only', await backoffice())).toEqual([401, 'UNAUTHENTICATED']);
  });

  it('backoffice + anonymous: tanpa header → tanpa principal; Bearer backoffice sah → principal; tidak sah/PIN → 401', async () => {
    expect(await get('or-backoffice')).toEqual([200, { tenantId: null }]);
    expect(await get('or-backoffice', await backoffice())).toEqual([200, { tenantId: I.tenant.A }]);
    expect(await get('or-backoffice', 'Bearer x.y.z')).toEqual([401, 'UNAUTHENTICATED']);
    expect(await get('or-backoffice', await pinBearer())).toEqual([401, 'UNAUTHENTICATED']);
  });

  it('anonymous + @RequiresPermission → 403 FORBIDDEN (fail closed), tanpa header maupun dengan token sah', async () => {
    expect(await get('perm')).toEqual([403, 'FORBIDDEN']);
    expect(await get('perm', 'Bearer x.y.z')).toEqual([403, 'FORBIDDEN']);
    expect(await get('perm-backoffice')).toEqual([403, 'FORBIDDEN']);
    expect(await get('perm-backoffice', await backoffice())).toEqual([403, 'FORBIDDEN']);
  });
});
