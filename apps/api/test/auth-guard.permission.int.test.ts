// CORE_IAM-002 (registry izin): `@RequiresPermission` di AuthGuard lewat HTTP (Fastify inject, Postgres asli role app
// + RLS). Izin dibaca ulang per request; tenant B tidak memengaruhi tenant A; registry tidak sah → app gagal start.
import { Controller, Get, Module } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, PERMISSION } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { CoreDeviceModule } from '../src/modules/core-device/index.js';
import { CoreIamModule, PermissionRegistryError } from '../src/modules/core-iam/index.js';
import { AuthSchemes, RequiresPermission, TokenService } from '../src/platform/auth/index.js';
import { createApp } from '../src/platform/http/create-app.js';
import { PlatformModule } from '../src/platform/platform.module.js';
import { deviceTokenLines } from '../src/seed/device-tokens.js';
import { e1SeedDevices } from '../src/seed/e1.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

@Controller('test-permission')
class PermissionProbeController {
  @Get('unlock')
  @RequiresPermission(PERMISSION.iamPinUnlock)
  unlock() {
    return { ok: true };
  }

  @Get('sell')
  @RequiresPermission(PERMISSION.posOrderCreate, PERMISSION.posPaymentCash)
  sell() {
    return { ok: true };
  }

  @Get('device')
  @AuthSchemes('device', 'bearer')
  @RequiresPermission(PERMISSION.posOrderCreate)
  device() {
    return { ok: true };
  }

  @Get('unregistered')
  @RequiresPermission('iam.tidak_terdaftar')
  unregistered() {
    return { ok: true };
  }
}
@Module({ controllers: [PermissionProbeController] })
class PermissionProbeModule {}

const I = E1_IDS;
const K1 = { tid: I.tenant.A, oid: I.outlet.A_SNP, did: I.device.A_SNP_K1 };
const B1 = { tid: I.tenant.B, oid: I.outlet.B_SNP, did: I.deviceB.B_SNP_K1 };

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;
let deviceK1 = '';

const bearer = async (w: typeof K1 & { sub: string }) =>
  `Bearer ${(await tokens.signAccess({ ...w, ver: 1 })).token}`;
const get = async (url: string, auth: string) => {
  const res = await app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: 'GET',
      url: `/api/test-permission/${url}`,
      headers: { authorization: auth },
    });
  return res.statusCode === 200 ? [200] : [res.statusCode, ApiErrorSchema.parse(res.json()).code];
};
const setGrant = (tenant: string, role: string, permission: string, on: boolean) =>
  admin.query(
    on
      ? `insert into iam.role_permission (id, tenant_id, role_id, permission)
           select platform.uuid_v7(), tenant_id, id, $3 from iam.role where tenant_id = $1 and code = $2
         on conflict do nothing`
      : `delete from iam.role_permission p using iam.role r
          where r.id = p.role_id and r.tenant_id = $1 and r.code = $2 and p.permission = $3`,
    [tenant, role, permission],
  );

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(
    appModule(testConfig(h.db.url('app')), { extraImports: [PermissionProbeModule] }),
    { corsOrigins: [], logger: false },
  );
  await seedIam(h, h.tenantDb);
  admin = await h.db.connect('admin');
  tokens = app.get(TokenService);
  const devices = e1SeedDevices();
  const lines = await deviceTokenLines(tokens, devices);
  const i = devices.findIndex((d) => d.deviceId === I.device.A_SNP_K1);
  deviceK1 = lines[i]?.split('\t')[1] ?? '';
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('@RequiresPermission (CORE_IAM-002)', () => {
  it('Owner (semua outlet) berizin → 200; Kasir tanpa iam.pin.unlock → 403; izin ganda wajib semua', async () => {
    const rina = await bearer({ ...K1, sub: I.user.Rina });
    const sari = await bearer({ ...K1, sub: I.user.Sari });
    const bima = await bearer({ ...K1, sub: I.user.Bima });
    expect(await get('unlock', rina)).toEqual([200]);
    expect(await get('unlock', sari)).toEqual([403, 'FORBIDDEN']);
    expect(await get('sell', sari)).toEqual([200]);
    expect(await get('sell', bima)).toEqual([403, 'FORBIDDEN']); // Barista tanpa izin jual
    await setGrant(I.tenant.A, 'kasir', PERMISSION.posPaymentCash, false);
    try {
      expect(await get('sell', sari)).toEqual([403, 'FORBIDDEN']); // satu dari dua izin dicabut
    } finally {
      await setGrant(I.tenant.A, 'kasir', PERMISSION.posPaymentCash, true);
    }
    expect(await get('sell', sari)).toEqual([200]);
  });

  it('pencabutan berlaku di request berikutnya (tanpa cache, token sama)', async () => {
    const rina = await bearer({ ...K1, sub: I.user.Rina });
    await setGrant(I.tenant.A, 'owner', PERMISSION.iamPinUnlock, false);
    try {
      expect(await get('unlock', rina)).toEqual([403, 'FORBIDDEN']);
    } finally {
      await setGrant(I.tenant.A, 'owner', PERMISSION.iamPinUnlock, true);
    }
    expect(await get('unlock', rina)).toEqual([200]);
  });

  it('token perangkat tanpa user → 403 meski route menerima skema Device', async () => {
    expect(await get('device', `Device ${deviceK1}`)).toEqual([403, 'FORBIDDEN']);
  });

  it('isolasi tenant: izin B dicabut tidak memengaruhi A; sub A dengan tid B → 401', async () => {
    const andi = await bearer({ ...B1, sub: I.userB.Andi });
    const rina = await bearer({ ...K1, sub: I.user.Rina });
    expect(await get('unlock', andi)).toEqual([200]);
    await setGrant(I.tenant.B, 'owner', PERMISSION.iamPinUnlock, false);
    try {
      expect(await get('unlock', andi)).toEqual([403, 'FORBIDDEN']);
      expect(await get('unlock', rina)).toEqual([200]);
    } finally {
      await setGrant(I.tenant.B, 'owner', PERMISSION.iamPinUnlock, true);
    }
    // Rina (tenant A) dengan konteks token tenant B: tidak terlihat lewat RLS → 401, izin A tidak bocor.
    expect(await get('unlock', await bearer({ ...B1, sub: I.user.Rina }))).toEqual([
      401,
      'UNAUTHENTICATED',
    ]);
  });

  it('izin route yang tidak terdaftar di registry → 500 (fail-closed), bukan 200', async () => {
    const rina = await bearer({ ...K1, sub: I.user.Rina });
    expect((await get('unregistered', rina))[0]).toBe(500);
  });
});

describe('startup', () => {
  it('registry tidak sah (prefiks asing) → app gagal start', async () => {
    const bad = CoreIamModule.forRoot([
      { module: 'core-shift', grants: [{ role: 'kasir', permission: 'pos.x' }] },
    ]);
    await expect(
      createApp(
        PlatformModule.forRoot(testConfig(h.db.url('app')), { imports: [CoreDeviceModule, bad] }),
        { corsOrigins: [], logger: false },
      ),
    ).rejects.toThrow(PermissionRegistryError);
  });
});
