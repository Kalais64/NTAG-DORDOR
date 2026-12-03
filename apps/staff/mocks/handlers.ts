// Server tiruan E1 (dev & Vitest) mengikuti kontrak `@seduhin/contracts` dan seed `E1-seed.md`.
// Bukan sumber kebenaran: API nyata tetap menghitung ulang semuanya.
import { ERROR_STATUS, PinLoginRequestSchema, type ApiErrorCode } from '@seduhin/contracts';
import { E1_DEVICE_TOKENS, E1_IDS as I, E1_STAFF } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';

export type DeviceKey = keyof typeof E1_DEVICE_TOKENS;
export type OutletKey = keyof typeof E1_STAFF;
export const outletOf = (d: DeviceKey) => d.slice(0, d.lastIndexOf('_')) as OutletKey;

export const fail = (code: ApiErrorCode, details?: object) =>
  HttpResponse.json(
    { code, message: code, ...(details && { details }) },
    { status: ERROR_STATUS[code] },
  );

interface MockUser {
  name: string;
  tenant: 'A' | 'B';
  outlet: OutletKey | null;
  role: 'owner' | 'kasir' | 'barista';
  pin: string;
}
const user = (name: string, outlet: OutletKey | null, role: MockUser['role'], pin: string) =>
  ({ name, tenant: name === 'Andi' || name === 'Dewi' ? 'B' : 'A', outlet, role, pin }) as const;
const USERS: Record<string, MockUser> = {
  [I.user.Rina]: user('Rina', null, 'owner', '900001'),
  [I.user.Sari]: user('Sari', 'A_SNP', 'kasir', '111111'),
  [I.user.Bima]: user('Bima', 'A_SNP', 'barista', '222222'),
  [I.user.Joko]: user('Joko', 'A_KMG', 'kasir', '333333'),
  [I.userB.Andi]: user('Andi', null, 'owner', '900002'),
  [I.userB.Dewi]: user('Dewi', 'B_SNP', 'kasir', '111111'),
};
export const PIN_POLICY = { maxAttempts: 5, lockMinutes: 15 };

const state = {
  /** Dinaikkan `expireMockSessions` → semua access token lama 401. */
  tokenGen: 0,
  failed: new Map<string, number>(),
  lockedUntil: new Map<string, number>(),
};
const resetters: (() => void)[] = [];

export function resetMockState() {
  state.tokenGen = 0;
  state.failed.clear();
  state.lockedUntil.clear();
  for (const r of resetters) r();
}
export const onReset = (fn: () => void) => resetters.push(fn);

/** Mensimulasikan access token 15 menit yang habis. */
export function expireMockSessions() {
  state.tokenGen += 1;
}

function deviceFrom(req: Request): DeviceKey | Response {
  const [scheme, token] = (req.headers.get('Authorization') ?? '').split(' ');
  if (scheme !== 'Device') return fail('UNAUTHENTICATED');
  const key = (Object.keys(E1_DEVICE_TOKENS) as DeviceKey[]).find(
    (k) => E1_DEVICE_TOKENS[k] === token,
  );
  if (!key) return fail('DEVICE_INVALID');
  return key === 'B_SNP_K9' ? fail('DEVICE_REVOKED') : key;
}

export interface MockSession {
  device: DeviceKey;
  userId: string;
  permissions: string[];
}
/** Access token tiruan: `mock.<gen>.<perangkat>.<userId>`. */
export function sessionFrom(req: Request): MockSession | Response {
  const [scheme, token = ''] = (req.headers.get('Authorization') ?? '').split(' ');
  const [, gen, device, userId = ''] = token.split('.');
  const u = USERS[userId];
  if (scheme !== 'Bearer' || gen !== String(state.tokenGen) || !u || !device)
    return fail('UNAUTHENTICATED');
  return { device: device as DeviceKey, userId, permissions: permissionsOf(u) };
}
const permissionsOf = (u: MockUser) =>
  u.role === 'barista' ? [] : ['shift.open', 'pos.order.create', 'pos.payment.cash'];

const iamHandlers = [
  http.get('/api/pos/staff', ({ request }) => {
    const d = deviceFrom(request);
    return d instanceof Response ? d : HttpResponse.json(E1_STAFF[outletOf(d)]);
  }),

  http.post('/api/auth/pin', async ({ request }) => {
    const d = deviceFrom(request);
    if (d instanceof Response) return d;
    const body = PinLoginRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const { userId, pin } = body.data;
    const u = USERS[userId];
    if (u?.tenant !== d.charAt(0))
      return fail('INVALID_CREDENTIALS', { attemptsLeft: PIN_POLICY.maxAttempts });
    if (u.outlet !== null && u.outlet !== outletOf(d)) return fail('USER_NOT_IN_OUTLET');

    const locked = state.lockedUntil.get(userId) ?? 0;
    if (locked > Date.now())
      return fail('PIN_LOCKED', { lockedUntil: new Date(locked).toISOString() });
    if (pin !== u.pin) {
      const n = (state.failed.get(userId) ?? 0) + 1;
      state.failed.set(userId, n >= PIN_POLICY.maxAttempts ? 0 : n);
      if (n < PIN_POLICY.maxAttempts)
        return fail('INVALID_CREDENTIALS', { attemptsLeft: PIN_POLICY.maxAttempts - n });
      const until = Date.now() + PIN_POLICY.lockMinutes * 60_000;
      state.lockedUntil.set(userId, until);
      return fail('PIN_LOCKED', { lockedUntil: new Date(until).toISOString() });
    }
    state.failed.set(userId, 0);
    return HttpResponse.json({
      accessToken: `mock.${String(state.tokenGen)}.${d}.${userId}`,
      expiresIn: 900,
      user: { id: userId, displayName: u.name, roleCode: u.role, permissions: permissionsOf(u) },
    });
  }),
];

export const handlers = [...iamHandlers];
