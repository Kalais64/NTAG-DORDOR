// Server tiruan sesi + login backoffice (CORE_IAM-005) mengikuti `@seduhin/contracts` (iam/backoffice). Bukan sumber
// kebenaran: penguncian akun, waktu setara, dan isolasi tenant diuji di API nyata.
import {
  BackofficeLoginRequestSchema,
  LogoutRequestSchema,
  RefreshRequestSchema,
  SelectTenantRequestSchema,
  type BackofficeSession,
} from '@seduhin/contracts';
import { E1_IDS as I, E1_STAFF } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';

import { fail, onReset } from './handlers';

type Tenant = 'A' | 'B';
const TENANT_NAME: Record<Tenant, string> = { A: 'KOTA Coffee', B: 'KOTA Makassar' };
/** Akun contoh: sandi berentropi rendah (bukan rahasia); `mustChange` → 403 `PASSWORD_CHANGE_REQUIRED`. */
export const BO_ACCOUNTS: Record<string, { name: string; tenants: Tenant[]; mustChange?: true }> = {
  'rina@kota.id': { name: 'Rina', tenants: ['A'] },
  'andi@kota.id': { name: 'Andi', tenants: ['A', 'B'] },
  'baru@kota.id': { name: 'Baru', tenants: ['A'], mustChange: true },
};
export const BO_PASSWORD = 'kopi-pagi';

const state = {
  gen: 0,
  seq: 0,
  /** Keanggotaan yang dicabut setelah login (→ 403 `NOT_A_MEMBER` saat menukar tiket). */
  revoked: new Set<string>(),
  usedJti: new Set<string>(),
  tickets: new Map<string, { email: string; tenant: Tenant; jti: string }>(),
  refresh: new Map<string, { email: string; tenant: Tenant; active: boolean }>(),
};
onReset(() => {
  Object.assign(state, { gen: 0, seq: 0 });
  for (const m of [state.revoked, state.usedJti, state.tickets, state.refresh]) m.clear();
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

/** Mencabut keanggotaan akun di brand itu (uji 403 `NOT_A_MEMBER`). */
export const revokeMockMembership = (email: string, tenant: Tenant) =>
  state.revoked.add(`${email}:${tenant}`);
/** Access token backoffice 15 mnt habis. */
export const expireMockBoAccess = () => (state.gen += 1);
/** Refresh token backoffice habis/dicabut: refresh berikutnya 401. */
export const expireMockBoRefresh = () => {
  for (const r of state.refresh.values()) r.active = false;
};

const OUTLETS = { A: ['A_SNP', 'A_KMG'], B: ['B_SNP'] } as const;

export const backofficeHandlers = [
  http.post('/api/auth/login', async ({ request }) => {
    const body = BackofficeLoginRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const acc = BO_ACCOUNTS[body.data.email];
    if (!acc || body.data.password !== BO_PASSWORD) return fail('LOGIN_FAILED');
    if (acc.mustChange) return fail('PASSWORD_CHANGE_REQUIRED', { changeTicket: jwtShape('t') });
    if (acc.tenants.length === 1)
      return HttpResponse.json({
        next: 'session',
        ...issueMockBoSession(body.data.email, acc.tenants[0] ?? 'A'),
      });
    const jti = crypto.randomUUID();
    const tenants = acc.tenants.map((t) => {
      const loginTicket = jwtShape('login_ticket');
      state.tickets.set(loginTicket, { email: body.data.email, tenant: t, jti });
      return { tenantId: I.tenant[t], name: TENANT_NAME[t], loginTicket };
    });
    return HttpResponse.json({ next: 'select_tenant', tenants });
  }),

  http.post('/api/auth/select-tenant', async ({ request }) => {
    const body = SelectTenantRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const t = state.tickets.get(body.data.loginTicket);
    if (!t || state.usedJti.has(t.jti)) return fail('UNAUTHENTICATED');
    state.usedJti.add(t.jti);
    if (state.revoked.has(`${t.email}:${t.tenant}`)) return fail('NOT_A_MEMBER');
    return HttpResponse.json(issueMockBoSession(t.email, t.tenant));
  }),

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
