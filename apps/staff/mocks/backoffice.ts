// Server tiruan sesi + login backoffice (CORE_IAM-005) mengikuti `@seduhin/contracts` (iam/backoffice). Bukan sumber
// kebenaran: penguncian akun, waktu setara, dan isolasi tenant diuji di API nyata.
import {
  BackofficeLoginRequestSchema,
  checkPassword,
  loadCommonPasswords,
  LogoutRequestSchema,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH_DEFAULT,
  PasswordChangeRequestSchema,
  PERMISSION,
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
export const BO_ACCOUNTS: Record<
  string,
  { name: string; tenants: Tenant[]; mustChange?: true; expiredTicket?: true; manager?: true }
> = {
  'rina@kota.id': { name: 'Rina', tenants: ['A'] },
  'andi@kota.id': { name: 'Andi', tenants: ['A', 'B'] },
  'baru@kota.id': { name: 'Baru', tenants: ['A'], mustChange: true },
  'baru2@kota.id': { name: 'Baru Multi', tenants: ['A', 'B'], mustChange: true },
  'kedaluwarsa@kota.id': {
    name: 'Kedaluwarsa',
    tenants: ['A'],
    mustChange: true,
    expiredTicket: true,
  },
  /** Manager A·SNP saja (CORE_POS-005 AC3/AC4): setelan outlet hanya-baca. */
  'mila@kota.id': { name: 'Mila', tenants: ['A'], manager: true },
};
export const MILA_ID = '0193f000-0000-7000-8000-00000000a103';
export const BO_PASSWORD = 'kopi-pagi';

const defaultMustChange = () =>
  new Set(
    Object.entries(BO_ACCOUNTS)
      .filter(([, a]) => a.mustChange)
      .map(([e]) => e),
  );

const state = {
  gen: 0,
  seq: 0,
  minLength: PASSWORD_MIN_LENGTH_DEFAULT,
  /** Keanggotaan yang dicabut setelah login (→ 403 `NOT_A_MEMBER` saat menukar tiket). */
  revoked: new Set<string>(),
  usedJti: new Set<string>(),
  tickets: new Map<string, { email: string; tenant: Tenant; jti: string }>(),
  changeTickets: new Map<string, { email: string; expiresAt: number; used: boolean }>(),
  passwords: new Map<string, string>(),
  mustChange: defaultMustChange(),
  failed: new Map<string, number>(),
  locked: new Set<string>(),
  refresh: new Map<string, { email: string; tenant: Tenant; active: boolean }>(),
};
onReset(() => {
  Object.assign(state, { gen: 0, seq: 0, minLength: PASSWORD_MIN_LENGTH_DEFAULT });
  for (const m of [
    state.revoked,
    state.usedJti,
    state.tickets,
    state.changeTickets,
    state.passwords,
    state.failed,
    state.locked,
    state.refresh,
  ])
    m.clear();
  state.mustChange = defaultMustChange();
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
/** Setelan `auth.password_min_length` tiruan (CORE_IAM-006). */
export const setMockPasswordMinLength = (n: number) => {
  state.minLength = n;
};
/** Hanguskan semua tiket ganti sandi wajib (uji 401 kedaluwarsa). */
export const expireMockChangeTickets = () => {
  for (const t of state.changeTickets.values()) t.expiresAt = Date.now() - 1;
};
/** Kunci akun backoffice tiruan (uji 401 `LOGIN_FAILED` saat terkunci). */
export const lockMockBoAccount = (email: string) => {
  state.locked.add(email);
};

const passwordOf = (email: string) => state.passwords.get(email) ?? BO_PASSWORD;
const checkPolicy = async (email: string, tenants: readonly Tenant[], cur: string, next: string) =>
  checkPassword(next, {
    minLength: state.minLength,
    identity: [email.split('@')[0] ?? '', ...tenants.map((t) => TENANT_NAME[t])],
    current: cur,
    common: await loadCommonPasswords(),
  });

function issueChangeTicket(email: string, expiresAt = Date.now() + 5 * 60_000) {
  const ticket = jwtShape('login_ticket');
  state.changeTickets.set(ticket, { email, expiresAt, used: false });
  return ticket;
}

function completeLogin(email: string, tenants: readonly Tenant[]) {
  if (tenants.length === 1)
    return HttpResponse.json({
      next: 'session',
      ...issueMockBoSession(email, tenants[0] ?? 'A'),
    });
  const jti = crypto.randomUUID();
  const list = tenants.map((t) => {
    const loginTicket = jwtShape('login_ticket');
    state.tickets.set(loginTicket, { email, tenant: t, jti });
    return { tenantId: I.tenant[t], name: TENANT_NAME[t], loginTicket };
  });
  return HttpResponse.json({ next: 'select_tenant', tenants: list });
}

const OUTLETS = { A: ['A_SNP', 'A_KMG'], B: ['B_SNP'] } as const;
const OWNER_PERMISSIONS: string[] = [
  PERMISSION.shiftOpen,
  PERMISSION.posOrderCreate,
  PERMISSION.iamOutletSettingsView,
  PERMISSION.posSettingsManage,
  PERMISSION.iamStaffManage,
  PERMISSION.catalogManage,
];
const MANAGER_PERMISSIONS: string[] = [
  PERMISSION.iamOutletSettingsView,
  PERMISSION.iamStaffManage,
  PERMISSION.catalogManage,
];
/** Izin yang dicabut operator (uji 403), per `izin:email:outletId`. */
const permRevoked = new Set<string>();
onReset(() => {
  permRevoked.clear();
});
export const revokeMockPermission = (permission: string, email: string, outletId: string) =>
  permRevoked.add(`${permission}:${email}:${outletId}`);
export const revokeMockSettingsView = (email: string, outletId: string) =>
  revokeMockPermission(PERMISSION.iamOutletSettingsView, email, outletId);

/** Peran pengganti per `email:outletId` (uji aktor berpangkat terendah yang memegang `iam.staff.manage`). */
const roleOverride = new Map<string, string>();
onReset(() => {
  roleOverride.clear();
});
export const setMockRole = (email: string, outletId: string, roleCode: string) =>
  roleOverride.set(`${email}:${outletId}`, roleCode);

/** Penugasan outlet + izin akun backoffice tiruan (sumber `/bo/me` dan guard setelan outlet). */
function assignments(email: string, t: Tenant) {
  const manager = BO_ACCOUNTS[email]?.manager === true;
  return OUTLETS[t]
    .filter((o) => !manager || o === 'A_SNP')
    .map((o) => ({
      key: o,
      id: I.outlet[o],
      roleCode: roleOverride.get(`${email}:${I.outlet[o]}`) ?? (manager ? 'manager' : 'owner'),
      permissions: (manager ? MANAGER_PERMISSIONS : OWNER_PERMISSIONS).filter(
        (p) => !permRevoked.has(`${p}:${email}:${I.outlet[o]}`),
      ),
    }));
}

/** Pemanggil backoffice dari header `Authorization` (`bo:<gen>:<email>:<tenant>`); selain itu 401. */
export function boCaller(request: Request) {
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
  const userId = acc.manager ? MILA_ID : t === 'A' ? I.user.Rina : I.userB.Andi;
  return { email, userId, tenant: t, account: acc, outlets: assignments(email, t) };
}

export const backofficeHandlers = [
  http.post('/api/auth/login', async ({ request }) => {
    const body = BackofficeLoginRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const acc = BO_ACCOUNTS[body.data.email];
    if (
      !acc ||
      state.locked.has(body.data.email) ||
      body.data.password.normalize('NFC') !== passwordOf(body.data.email).normalize('NFC')
    )
      return fail('LOGIN_FAILED');
    if (state.mustChange.has(body.data.email))
      return fail('PASSWORD_CHANGE_REQUIRED', {
        changeTicket: issueChangeTicket(
          body.data.email,
          acc.expiredTicket ? Date.now() - 1 : undefined,
        ),
      });
    return completeLogin(body.data.email, acc.tenants);
  }),

  http.get('/api/auth/password-policy', () =>
    HttpResponse.json({ minLength: state.minLength, maxLength: PASSWORD_MAX_LENGTH }),
  ),

  http.post('/api/auth/password/change', async ({ request }) => {
    const body = PasswordChangeRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const { changeTicket, currentPassword: cur, newPassword: next } = body.data;

    if (changeTicket !== undefined) {
      const t = state.changeTickets.get(changeTicket);
      if (!t || t.used || t.expiresAt <= Date.now()) return fail('UNAUTHENTICATED');
      t.used = true;
      const acc = BO_ACCOUNTS[t.email];
      // QA-I006-02 (#94): mode wajib memverifikasi `currentPassword`; gagal → 401 UNAUTHENTICATED seragam.
      if (!acc || cur.normalize('NFC') !== passwordOf(t.email).normalize('NFC'))
        return fail('UNAUTHENTICATED');
      const check = await checkPolicy(t.email, acc.tenants, cur, next);
      if (!check.ok)
        return fail('PASSWORD_POLICY', {
          reasons: check.reasons,
          changeTicket: issueChangeTicket(t.email, t.expiresAt),
        });
      state.passwords.set(t.email, next.normalize('NFC'));
      state.mustChange.delete(t.email);
      return completeLogin(t.email, acc.tenants);
    }

    const c = boCaller(request);
    if (c instanceof Response) return c;
    if (
      state.locked.has(c.email) ||
      cur.normalize('NFC') !== passwordOf(c.email).normalize('NFC')
    ) {
      const n = (state.failed.get(c.email) ?? 0) + 1;
      state.failed.set(c.email, n);
      if (n >= 5) state.locked.add(c.email);
      return fail('LOGIN_FAILED');
    }
    const check = await checkPolicy(c.email, c.account.tenants, cur, next);
    if (!check.ok) return fail('PASSWORD_POLICY', { reasons: check.reasons });
    state.passwords.set(c.email, next.normalize('NFC'));
    state.failed.delete(c.email);
    for (const r of state.refresh.values()) {
      if (r.email === c.email && r.tenant === c.tenant) r.active = false;
    }
    return HttpResponse.json({ next: 'session', ...issueMockBoSession(c.email, c.tenant) });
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
    const c = boCaller(request);
    if (c instanceof Response) return c;
    return HttpResponse.json({
      user: { id: c.userId, displayName: c.account.name },
      account: { email: c.email },
      tenant: { id: I.tenant[c.tenant], name: TENANT_NAME[c.tenant], status: 'active' },
      outlets: c.outlets.map((o) => ({
        id: o.id,
        code: E1_STAFF[o.key].outlet.code,
        name: E1_STAFF[o.key].outlet.name,
        status: 'active',
        roleCode: o.roleCode,
        permissions: o.permissions,
      })),
    });
  }),
];
