// CORE_IAM-010 AC5 (ADR-002 Adendum 3 Am. 1 butir 4): pemindai metadata SEMUA route terdaftar di akar komposisi.
// Route backoffice + `@RequiresPermission` tanpa `@PermissionScope` sah, `@PermissionScope` tanpa `@RequiresPermission`,
// atau `outletParam` yang tidak ada di path → test gagal (fail-closed di CI, bukan hanya 403 saat runtime).
import 'reflect-metadata';
import { All, Controller, Get, Module, Patch, Put, SetMetadata } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { appModule } from './app.module.js';
import { AUTH_SCHEMES } from './platform/auth/auth.decorators.js';
import { RequiresPermission } from './platform/auth/index.js';
import { PermissionScope } from './platform/auth/permission-scope.js';
import {
  ANONYMOUS_ROUTE_ALLOWLIST,
  anonymousRouteViolations,
  collectControllers,
  collectRoutes,
  routeCorsMethodViolations,
  routePermissionViolations,
} from './platform/auth/route-metadata.js';
import type { ApiConfig } from './platform/config/api-config.js';
import { CORS_ALLOWED_METHODS } from './platform/http/create-app.js';
import { RequiresModule } from './platform/modules/index.js';

// Skema `backoffice` (CORE_IAM-005) ditulis lewat metadata mentah agar test ini tidak bergantung pada tipe `AuthScheme`.
const Backoffice = () => SetMetadata(AUTH_SCHEMES, ['backoffice']);
const P = 'iam.pin.unlock';

@Controller('outlets/:outletId/x')
@Backoffice()
class GoodController {
  @Put()
  @RequiresPermission(P)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  @RequiresModule('MOD_KDS')
  outlet() {
    return true;
  }

  @Get('tenant')
  @RequiresPermission(P)
  @PermissionScope({ scope: 'tenant' })
  tenant() {
    return true;
  }

  @Get('me')
  me() {
    return true;
  }
}

@Controller('bad')
class BadController {
  @Get('a')
  @Backoffice()
  @RequiresPermission(P)
  noScope() {
    return true;
  }

  @Get('b')
  @Backoffice()
  @PermissionScope({ scope: 'tenant' })
  scopeWithoutPermission() {
    return true;
  }

  @Get('c')
  @Backoffice()
  @RequiresPermission(P)
  @PermissionScope({ scope: 'outlet', outletParam: 'outletId' })
  paramMissing() {
    return true;
  }

  @Get('d')
  @RequiresPermission(P)
  @PermissionScope({ scope: 'any_outlet' })
  scopeOnPinRoute() {
    return true;
  }

  @Get('e')
  @Backoffice()
  @RequiresPermission(P)
  @PermissionScope({ scope: 'any_outlet' })
  @RequiresModule('MOD_KDS')
  moduleWithoutOutlet() {
    return true;
  }

  @Get('f')
  @Backoffice()
  @RequiresPermission(P)
  @PermissionScope({ scope: 'outlet' } as never)
  invalidScope() {
    return true;
  }
}

@Module({ controllers: [BadController] })
class BadModule {}
@Module({})
class Root {}
@Module({})
class Mid {}

describe('pemindai metadata route (CORE_IAM-010 AC5)', () => {
  it('semua route terdaftar di app lolos aturan cakupan izin', () => {
    const routes = collectRoutes(collectControllers(appModule({} as ApiConfig)));
    expect(routes.map((r) => r.name)).toContain('HealthController#health');
    expect(routes.length).toBeGreaterThan(5);
    expect(routePermissionViolations(routes)).toEqual([]);
  });

  it('route sah (outlet + modul, tenant, tanpa izin) → tanpa pelanggaran; path menggabungkan prefiks kelas', () => {
    const routes = collectRoutes([GoodController]);
    expect(routes.map((r) => r.path)).toContain('/outlets/:outletId/x');
    expect(routePermissionViolations(routes)).toEqual([]);
  });

  it('setiap pelanggaran tertangkap, termasuk modul DynamicModule bertingkat', () => {
    const root = { module: Root, imports: [{ module: Mid, imports: [BadModule] }] };
    const found = routePermissionViolations(collectRoutes(collectControllers(root)));
    const of = (m: string) => found.filter((f) => f.startsWith(`BadController#${m} `));
    expect(of('noScope')).toEqual([expect.stringContaining('tanpa @PermissionScope')]);
    expect(of('scopeWithoutPermission')).toEqual([
      expect.stringContaining('@PermissionScope tanpa @RequiresPermission'),
    ]);
    expect(of('paramMissing')).toEqual([expect.stringContaining(':outletId tidak ada di path')]);
    expect(of('scopeOnPinRoute')).toEqual([expect.stringContaining('non-backoffice')]);
    expect(of('moduleWithoutOutlet')).toEqual([expect.stringContaining('tanpa cakupan outlet')]);
    expect(of('invalidScope')).toContainEqual(expect.stringContaining('tidak sah'));
    expect(found).toHaveLength(6);
  });

  it('QA-I006-03: skema anonymous ber-@RequiresPermission/@PermissionScope/@RequiresModule ditolak & allowlist statis ditegakkan', () => {
    const prodRoutes = collectRoutes(collectControllers(appModule({} as ApiConfig)));
    expect(anonymousRouteViolations(prodRoutes)).toEqual([]);
    expect(
      prodRoutes
        .filter((r) => r.schemes.includes('anonymous'))
        .map((r) => `${r.name} (${r.path})`)
        .sort(),
    ).toEqual([...ANONYMOUS_ROUTE_ALLOWLIST].sort());

    @Controller('anon-bad')
    class BadAnonController {
      @Get('perm')
      @SetMetadata(AUTH_SCHEMES, ['anonymous'])
      @RequiresPermission(P)
      anonPerm() {
        return true;
      }

      @Get('bo-perm')
      @SetMetadata(AUTH_SCHEMES, ['backoffice', 'anonymous'])
      @RequiresPermission(P)
      @PermissionScope({ scope: 'tenant' })
      boAnonPermScoped() {
        return true;
      }

      @Get('scope-only')
      @SetMetadata(AUTH_SCHEMES, ['anonymous'])
      @PermissionScope({ scope: 'tenant' })
      anonScope() {
        return true;
      }

      @Get('mod')
      @SetMetadata(AUTH_SCHEMES, ['anonymous'])
      @RequiresModule('MOD_KDS')
      anonModule() {
        return true;
      }

      @Get('unlisted')
      @SetMetadata(AUTH_SCHEMES, ['anonymous'])
      anonUnlisted() {
        return true;
      }
    }

    const routes = collectRoutes([BadAnonController]);
    const permFound = routePermissionViolations(routes);
    const of = (m: string) => permFound.filter((f) => f.startsWith(`BadAnonController#${m} `));
    expect(of('anonPerm')).toContainEqual(expect.stringContaining('skema anonymous'));
    expect(of('boAnonPermScoped')).toContainEqual(expect.stringContaining('skema anonymous'));
    expect(of('anonScope')).toContainEqual(expect.stringContaining('skema anonymous'));
    expect(of('anonModule')).toContainEqual(expect.stringContaining('skema anonymous'));
    expect(of('anonUnlisted')).toEqual([]);

    const allowFound = anonymousRouteViolations(routes);
    expect(allowFound).toContain(
      'BadAnonController#anonUnlisted (/anon-bad/unlisted): skema anonymous di luar allowlist',
    );
    expect(allowFound).toHaveLength(5);
  });

  it('pagar CORS: semua HTTP method rute terdaftar di app ada di CORS_ALLOWED_METHODS', () => {
    const prodRoutes = collectRoutes(collectControllers(appModule({} as ApiConfig)));
    const methods = new Set(prodRoutes.map((r) => r.method));
    expect(methods.has('GET')).toBe(true);
    expect(methods.has('POST')).toBe(true);
    expect(methods.has('PUT')).toBe(true);
    expect(methods.has('PATCH')).toBe(true);
    expect(routeCorsMethodViolations(prodRoutes, CORS_ALLOWED_METHODS)).toEqual([]);

    // Regresi default `@fastify/cors` (GET/HEAD/POST saja) wajib tertangkap pada rute produksi.
    const fastifyDefaultViolations = routeCorsMethodViolations(prodRoutes, ['GET', 'HEAD', 'POST']);
    expect(fastifyDefaultViolations.some((v) => v.includes('(PUT '))).toBe(true);
    expect(fastifyDefaultViolations.some((v) => v.includes('(PATCH '))).toBe(true);

    // Method baru di luar CORS_ALLOWED_METHODS juga wajib tertangkap.
    @Controller('cors-guard')
    class ExtraMethodController {
      @Patch('ok')
      patchOk() {
        return true;
      }

      @All('wild')
      wild() {
        return true;
      }
    }
    const extraRoutes = collectRoutes([ExtraMethodController]);
    expect(routeCorsMethodViolations(extraRoutes, CORS_ALLOWED_METHODS)).toEqual([
      'ExtraMethodController#wild (ALL /cors-guard/wild): method tidak diizinkan oleh CORS',
    ]);
  });
});
