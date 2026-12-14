// Harness CORE_IAM-007: app lengkap (Fastify inject, role app + RLS) di atas seed E1 bagian 1, token backoffice asli,
// token perangkat E1 untuk login PIN, plus fixture test Mila (Manager SNP), Budi (kasir SNP+KMG), Yudi (Owner kedua).
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiErrorSchema,
  PinLoginResponseSchema,
  StaffAdminListResponseSchema,
  StaffSchema,
} from '@seduhin/contracts';
import type { Staff } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { deviceTokenLines } from '../src/seed/device-tokens.js';
import { e1SeedDevices } from '../src/seed/e1.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

export const I = E1_IDS;
export const Mila = uuidv7();
export const Budi = uuidv7();
export const Yudi = uuidv7();

export interface Who {
  tenant: string;
  user: string;
}
export const rina: Who = { tenant: I.tenant.A, user: I.user.Rina };
export const mila: Who = { tenant: I.tenant.A, user: Mila };
export const yudi: Who = { tenant: I.tenant.A, user: Yudi };
export const andi: Who = { tenant: I.tenant.B, user: I.userB.Andi };

export interface Res {
  statusCode: number;
  json(): unknown;
}
export const code = (res: Res) => [res.statusCode, ApiErrorSchema.parse(res.json()).code];
export const staffOf = (res: Res): Staff => StaffSchema.parse(res.json());

export interface StaffHarness {
  h: Harness;
  app: NestFastifyApplication;
  admin: pg.Client;
  /** Token perangkat E1 (A·SNP·K1, A·SNP·K2). */
  dev: { K1: string; K2: string };
  call(
    who: Who,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    url: string,
    body?: object,
  ): Promise<Res>;
  pinLogin(userId: string, pin: string, device?: string): Promise<Res>;
  refresh(token: string, device?: string): Promise<Res>;
  posStaff(device?: string): Promise<string[]>;
  /** Tambah staf langsung (admin) dengan peran sistem; `outlets` kosong = semua outlet. */
  addStaff(
    id: string,
    tenant: string,
    name: string,
    roleCode: string,
    outlets: string[],
  ): Promise<void>;
  stop(): Promise<void>;
}

export async function startStaffHarness(): Promise<StaffHarness> {
  const h = await startHarness({ seed: false });
  const app = await createApp(appModule(testConfig(h.db.url('app'))), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  const admin = await h.db.connect('admin');
  const tokens = app.get(TokenService);
  const devices = e1SeedDevices();
  const lines = await deviceTokenLines(tokens, devices);
  const byId = new Map(devices.map((d, i) => [d.deviceId, lines[i]?.split('\t')[1] ?? '']));
  const dev = { K1: byId.get(I.device.A_SNP_K1) ?? '', K2: byId.get(I.device.A_SNP_K2) ?? '' };
  const inject = (method: string, url: string, authorization: string, payload?: object) =>
    app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method: method as 'GET',
        url: `/api${url}`,
        headers: { authorization },
        ...(payload ? { payload } : {}),
      });
  const addStaff: StaffHarness['addStaff'] = async (id, tenant, name, roleCode, outlets) => {
    await admin.query(`insert into iam."user" (id, tenant_id, display_name) values ($1, $2, $3)`, [
      id,
      tenant,
      name,
    ]);
    for (const o of outlets.length ? outlets : [null])
      await admin.query(
        `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
           select platform.uuid_v7(), tenant_id, $2, id, $4 from iam.role
            where tenant_id = $1 and code = $3 and is_system`,
        [tenant, id, roleCode, o],
      );
  };
  await addStaff(Mila, I.tenant.A, 'Mila', 'manager', [I.outlet.A_SNP]);
  await addStaff(Budi, I.tenant.A, 'Budi', 'kasir', [I.outlet.A_SNP, I.outlet.A_KMG]);
  await addStaff(Yudi, I.tenant.A, 'Yudi', 'owner', []);
  return {
    h,
    app,
    admin,
    dev,
    async call(who, method, url, body) {
      const bearer = await tokens.signBackofficeAccess({
        sub: who.user,
        tid: who.tenant,
        aid: uuidv7(),
      });
      return inject(method, url, `Bearer ${bearer}`, body);
    },
    pinLogin: (userId, pin, device = dev.K1) =>
      inject('POST', '/auth/pin', `Device ${device}`, { userId, pin }),
    refresh: (token, device = dev.K1) =>
      inject('POST', '/auth/refresh', `Device ${device}`, { refreshToken: token }),
    async posStaff(device = dev.K1) {
      const res = await inject('GET', '/pos/staff', `Device ${device}`);
      return res.json<{ staff: { displayName: string }[] }>().staff.map((s) => s.displayName);
    },
    addStaff,
    async stop() {
      await admin.end();
      await app.close();
      await h.stop();
    },
  };
}

/** Refresh token dari login PIN 200. */
export const refreshTokenOf = (res: Res) => PinLoginResponseSchema.parse(res.json()).refreshToken;

/** Audit `action` (urut id), kolom yang dicek test. */
export async function auditsOf(x: StaffHarness, action: string) {
  const { rows } = await x.admin.query<{
    tenant_id: string;
    outlet_id: string | null;
    actor_user_id: string | null;
    entity_id: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  }>(
    `select tenant_id, outlet_id, actor_user_id, entity_id, before, after
       from platform.audit_log where action = $1 order by id`,
    [action],
  );
  return rows;
}

/** Status sesi user (urut), semua jenis atau satu `kind`. */
export async function sessionStatuses(x: StaffHarness, userId: string, kind?: string) {
  const { rows } = await x.admin.query<{ status: string }>(
    `select status::text from iam.auth_session where user_id = $1 and ($2::text is null or kind::text = $2)
      order by 1`,
    [userId, kind ?? null],
  );
  return rows.map((r) => r.status);
}

/** Body `POST /iam/staff` kasir (default outlet A·SNP). */
export const kasir = (
  displayName: string,
  outlets: string[] | 'all' = [I.outlet.A_SNP],
  pin?: string,
) => ({
  displayName,
  roleCode: 'kasir',
  outlets,
  ...(pin ? { pin } : {}),
});

/** `GET /iam/staff` sebagai `who`. */
export const list = async (x: StaffHarness, who: Who) =>
  StaffAdminListResponseSchema.parse((await x.call(who, 'GET', '/iam/staff')).json()).staff;
