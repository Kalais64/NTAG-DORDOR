// PLATFORM-010 AC5–AC6: CLI (proses/pool terpisah dari API, tanpa waker) mengaktifkan KDS → relay API menerbitkan lewat
// poll → `RelayPublished` membuang cache ModuleGuard (≤ OUTBOX_POLL_MS + 1 dtk) dan SSE outlet menerima
// `OutletModuleEnabled/Disabled` ref `{outletId}` saja; outlet lain dan tenant lain tidak menerima.
import type { AddressInfo } from 'node:net';

import { Controller, Module, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { SseMessageSchema, streamPath } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { createApp } from '../src/platform/http/create-app.js';
import { RequiresModule } from '../src/platform/modules/index.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { cliDeps } from './outlet-support.js';
import { runCommand } from './provisioning-support.js';
import { isEvent, openStream } from './sse-support.js';
import type { SseClient } from './sse-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const ORIGIN = 'http://localhost:5173';
const POLL_MS = 300;

@Controller('test-kds')
class KdsTestController {
  @Post('ping')
  @RequiresModule('MOD_KDS')
  ping() {
    return { ok: true };
  }
}
@Module({ controllers: [KdsTestController] })
class KdsTestModule {}

let h: Harness;
let app: NestFastifyApplication;
let base: string;
let tokens: TokenService;
const open: SseClient[] = [];

const device = (tid: string, oid: string, did: string) =>
  tokens.signDevice({ typ: 'device', tid, oid, did, ver: 1 }).then((t) => `Device ${t}`);
/** Token akses PIN kasir (endpoint POS default `bearer`); token perangkat untuk stream SSE. */
const bearer = async (sub: string, tid: string, oid: string, did: string) =>
  `Bearer ${(await tokens.signAccess({ sub, tid, oid, did, ver: 1 })).token}`;
const stream = async (oid: string, auth: string) => {
  const c = await openStream(`${base}${streamPath(oid)}`, { authorization: auth, origin: ORIGIN });
  open.push(c);
  await c.next((f) => f.event === 'hello');
  return c;
};
const ping = async (auth: string) =>
  (await fetch(`${base}/test-kds/ping`, { method: 'POST', headers: { authorization: auth } }))
    .status;
const cli = (cmd: 'module:enable' | 'module:disable') =>
  runCommand(cliDeps(h), cmd, {
    'tenant-code': 'KOTA',
    'outlet-code': 'SNP',
    module: 'MOD_KDS',
    note: 'uji guard',
  });

beforeAll(async () => {
  h = await startHarness({ seed: false });
  await seedIam(h, h.tenantDb);
  const config = testConfig(h.db.url('app'), {
    OUTBOX_RELAY: 'on',
    SYS_RELAY_DATABASE_URL: h.db.url('sys_relay'),
    OUTBOX_WORKER: 'on',
    SYS_BOSS_DATABASE_URL: h.db.url('sys_boss'),
    OUTBOX_POLL_MS: String(POLL_MS),
  });
  app = await createApp(appModule(config, { extraImports: [KdsTestModule] }), {
    corsOrigins: [ORIGIN],
    logger: false,
  });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  base = `http://127.0.0.1:${String(port)}/api`;
  tokens = app.get(TokenService);
});
afterAll(async () => {
  for (const c of open) c.close();
  await app.close();
  await h.stop();
});

describe('cli.module.guard-invalidation (AC5) + sse.module-toggle (AC6)', () => {
  it('CLI enable/disable → guard berubah ≤ poll + 1 dtk; SSE hanya ke outlet target, ref tanpa module/config', async () => {
    const snp = await device(I.tenant.A, I.outlet.A_SNP, I.device.A_SNP_K1);
    const kmg = await device(I.tenant.A, I.outlet.A_KMG, I.device.A_KMG_K1);
    const bSnp = await device(I.tenant.B, I.outlet.B_SNP, I.deviceB.B_SNP_K1);
    const [sSnp, sKmg, sB] = [
      await stream(I.outlet.A_SNP, snp),
      await stream(I.outlet.A_KMG, kmg),
      await stream(I.outlet.B_SNP, bSnp),
    ];

    const sari = await bearer(I.user.Sari, I.tenant.A, I.outlet.A_SNP, I.device.A_SNP_K1);
    const dewi = await bearer(I.userB.Dewi, I.tenant.B, I.outlet.B_SNP, I.deviceB.B_SNP_K1);
    expect(await ping(sari)).toBe(403); // cache terisi: nonaktif

    for (const [cmd, type, status] of [
      ['module:enable', 'OutletModuleEnabled', 201],
      ['module:disable', 'OutletModuleDisabled', 403],
    ] as const) {
      const started = Date.now();
      expect((await cli(cmd)).exit).toBe(0);
      await expect.poll(() => ping(sari), { timeout: POLL_MS + 1000, interval: 50 }).toBe(status);
      expect(Date.now() - started).toBeLessThanOrEqual(POLL_MS + 1000 + 500); // + overhead CLI

      const frame = await sSnp.next((f) => isEvent(f) && f.event === type);
      const msg = SseMessageSchema.parse(frame.data);
      expect({ type: msg.type, outletId: msg.outletId, ref: msg.ref }).toEqual({
        type,
        outletId: I.outlet.A_SNP,
        ref: { outletId: I.outlet.A_SNP },
      });
    }
    // Outlet lain tenant sama dan tenant lain tidak menerima event modul.
    await new Promise((r) => setTimeout(r, POLL_MS * 2));
    for (const c of [sKmg, sB])
      expect(
        c.frames.filter((f) => isEvent(f) && String(f.event).startsWith('OutletModule')),
      ).toEqual([]);
    expect(await ping(dewi)).toBe(403);
  });
});
