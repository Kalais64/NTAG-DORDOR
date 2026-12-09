// Server tiruan sesi backoffice (CORE_IAM-005) mengikuti `@seduhin/contracts` (iam/backoffice). Bukan sumber
// kebenaran: penguncian akun, waktu setara, dan isolasi tenant diuji di API nyata.
import {
  LogoutRequestSchema,
  RefreshRequestSchema,
  type BackofficeSession,
} from '@seduhin/contracts';
import { E1_IDS as I, E1_STAFF } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';

import { fail, onReset } from './handlers';

type Tenant = 'A' | 'B';
const TENANT_NAME: Record<Tenant, string> = { A: 'KOTA Coffee', B: 'KOTA Makassar' };
/** Akun contoh dan brand tempat ia menjadi anggota aktif. */
export const BO_ACCOUNTS: Record<string, { name: string; tenants: Tenant[] }> = {
  'rina@kota.id': { name: 'Rina', tenants: ['A'] },
  'andi@kota.id': { name: 'Andi', tenants: ['A', 'B'] },
};

const state = {
  gen: 0,
  seq: 0,
  refresh: new Map<string, { email: string; tenant: Tenant; active: boolean }>(),
};
onReset(() => {
  Object.assign(state, { gen: 0, seq: 0 });
  state.refresh.clear();
});

/** Bentuk JWT (lolos `z.jwt()`) dibangun saat runtime; tanpa tanda tangan sungguhan. */
const b64url = (o: object) =>
  btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwtShape = (typ: string) =>
  [b64url({ alg: 'EdDSA' }), b64url({ typ, n: ++state.seq }), b64url({ s: state.seq })].join('.');

/** Sesi backoffice tiruan (juga dipakai test untuk masuk tanpa UI login). */
export function issueMockBoSession(email: string, tenant: Tenant): BackofficeSession {
  const refreshToken = jwtShape('refresh');
  state.refresh.set(refreshToken, { email, tenant, active: true });
  return {
    accessToken: `bo:${String(state.gen)}:${email}:${tenant}`,
    expiresIn: 900,
    refreshToken,
    refreshExpiresAt: new Date(Date.now() + 168 * 3_600_000).toISOString(),
  };
}

/** Access token backoffice 15 mnt habis. */
export const expireMockBoAccess = () => (state.gen += 1);
/** Refresh token backoffice habis/dicabut: refresh berikutnya 401. */
export const expireMockBoRefresh = () => {
  for (const r of state.refresh.values()) r.active = false;
};

const OUTLETS = { A: ['A_SNP', 'A_KMG'], B: ['B_SNP'] } as const;

export const backofficeHandlers = [
  // Tanpa header `Authorization` = sesi backoffice; dengan header → diteruskan ke handler PIN (`handlers.ts`).
  http.post('/api/auth/refresh', async ({ request }) => {
    if (request.headers.has('Authorization')) return;
    const body = RefreshRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const r = state.refresh.get(body.data.refreshToken);
    if (!r?.active) return fail('UNAUTHENTICATED');
    r.active = false;
    return HttpResponse.json(issueMockBoSession(r.email, r.tenant));
  }),

  http.post('/api/auth/logout', async ({ request }) => {
    if (request.headers.has('Authorization')) return;
    const body = LogoutRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const r = state.refresh.get(body.data.refreshToken);
    if (r) r.active = false;
    return new HttpResponse(null, { status: 204 });
  }),

  http.get('/api/bo/me', ({ request }) => {
    const [scheme, token = ''] = (request.headers.get('Authorization') ?? '').split(' ');
    const [kind, gen, email = '', tenant = ''] = token.split(':');
    const acc = BO_ACCOUNTS[email];
    const t = tenant as Tenant;
    if (
      scheme !== 'Bearer' ||
      kind !== 'bo' ||
      gen !== String(state.gen) ||
      !acc?.tenants.includes(t)
    )
      return fail('UNAUTHENTICATED');
    const user = t === 'A' ? I.user.Rina : I.userB.Andi;
    return HttpResponse.json({
      user: { id: user, displayName: acc.name },
      account: { email },
      tenant: { id: I.tenant[t], name: TENANT_NAME[t], status: 'active' },
      outlets: OUTLETS[t].map((o) => ({
        id: I.outlet[o],
        code: E1_STAFF[o].outlet.code,
        name: E1_STAFF[o].outlet.name,
        status: 'active',
        roleCode: 'owner',
        permissions: ['shift.open', 'pos.order.create'],
      })),
    });
  }),
];
