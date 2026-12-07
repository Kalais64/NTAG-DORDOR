// Server tiruan E1 (dev & Vitest) mengikuti kontrak `@seduhin/contracts` dan seed `E1-seed.md`.
// Bukan sumber kebenaran: API nyata tetap menghitung ulang semuanya.
import type { ApiErrorSchema } from '@seduhin/contracts';
import { ERROR_STATUS, OpenShiftRequestSchema, PinLoginRequestSchema } from '@seduhin/contracts';
import {
  E1_DEVICE_CLAIMS,
  E1_DEVICE_TOKENS,
  E1_IDS as I,
  E1_STAFF,
} from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';
import type { z } from 'zod';

export type DeviceKey = keyof typeof E1_DEVICE_TOKENS;
export type OutletKey = keyof typeof E1_STAFF;
export const outletOf = (d: DeviceKey) => d.slice(0, d.lastIndexOf('_')) as OutletKey;

/** Argumen `fail` diturunkan dari `ApiErrorSchema` (wire): drift kontrak memecahkan typecheck mock. */
type FailArgs<E = z.input<typeof ApiErrorSchema>> = E extends { code: infer C; details: infer D }
  ? [code: C, details: D]
  : E extends { code: infer C }
    ? [code: C]
    : never;

export const fail = (...[code, details]: FailArgs) =>
  HttpResponse.json(
    { code, message: code, ...(details !== undefined && { details }) },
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
  /** Staf yang dinonaktifkan/dicabut dari outlet (CORE_IAM-003). */
  disabled: new Set<string>(),
};
const resetters: (() => void)[] = [];

export function resetMockState() {
  state.tokenGen = 0;
  state.failed.clear();
  state.lockedUntil.clear();
  state.disabled.clear();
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
/**
 * CORE_IAM-003: staf dinonaktifkan/dicabut → token Bearer-nya 401 `UNAUTHENTICATED` pada request berikutnya,
 * hilang dari `GET /pos/staff`, login PIN 401 `INVALID_CREDENTIALS` tanpa menghitung percobaan.
 */
export function disableMockUser(name: string) {
  const id = Object.keys(USERS).find((k) => USERS[k]?.name === name);
  if (id) state.disabled.add(id);
}

/** Access token tiruan: `mock.<gen>.<perangkat>.<userId>`. */
export function sessionFrom(req: Request): MockSession | Response {
  const [scheme, token = ''] = (req.headers.get('Authorization') ?? '').split(' ');
  const [, gen, device, userId = ''] = token.split('.');
  const u = USERS[userId];
  if (
    scheme !== 'Bearer' ||
    gen !== String(state.tokenGen) ||
    !u ||
    !device ||
    state.disabled.has(userId)
  )
    return fail('UNAUTHENTICATED');
  return { device: device as DeviceKey, userId, permissions: permissionsOf(u) };
}
const permissionsOf = (u: MockUser) =>
  u.role === 'barista' ? [] : ['shift.open', 'pos.order.create', 'pos.payment.cash'];

const iamHandlers = [
  http.get('/api/pos/staff', ({ request }) => {
    const d = deviceFrom(request);
    if (d instanceof Response) return d;
    const list = E1_STAFF[outletOf(d)];
    return HttpResponse.json({
      ...list,
      staff: list.staff.filter((s) => !state.disabled.has(s.id)),
    });
  }),

  http.post('/api/auth/pin', async ({ request }) => {
    const d = deviceFrom(request);
    if (d instanceof Response) return d;
    const body = PinLoginRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const { userId, pin } = body.data;
    const u = USERS[userId];
    if (u?.tenant !== d.charAt(0) || state.disabled.has(userId))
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

// CORE_SHIFT-001: satu shift `open` per perangkat; ID sama = idempoten, ID dipakai perangkat lain = 409.
type WireShift = Record<string, unknown> & { id: string };
const shifts = new Map<DeviceKey, WireShift>();
onReset(() => {
  shifts.clear();
});
export const mockShiftOf = (device: DeviceKey) => shifts.get(device);
const defaultFloat = (d: DeviceKey) => (outletOf(d) === 'A_SNP' ? 200000 : 0);

const shiftHandlers = [
  http.get('/api/shifts/current', ({ request }) => {
    const s = sessionFrom(request);
    if (s instanceof Response) return s;
    const shift = shifts.get(s.device) ?? null;
    return HttpResponse.json({ shift, defaultOpeningFloat: defaultFloat(s.device) });
  }),

  http.post('/api/shifts/open', async ({ request }) => {
    const s = sessionFrom(request);
    if (s instanceof Response) return s;
    if (!s.permissions.includes('shift.open')) return fail('FORBIDDEN');
    const body = OpenShiftRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const { id, openingFloat } = body.data;
    const mine = shifts.get(s.device);
    if (mine)
      return mine.id === id
        ? HttpResponse.json(mine)
        : fail('SHIFT_ALREADY_OPEN', { shiftId: mine.id });
    if ([...shifts.values()].some((x) => x.id === id)) return fail('ID_UNAVAILABLE');
    const shift = {
      id,
      outletId: I.outlet[outletOf(s.device)],
      deviceId: E1_DEVICE_CLAIMS[s.device].did,
      businessDate: new Date().toISOString().slice(0, 10),
      openingFloat: openingFloat === undefined ? defaultFloat(s.device) : Number(openingFloat),
      openedBy: s.userId,
      openedAt: new Date().toISOString(),
      openedOffline: false,
      status: 'open',
    };
    shifts.set(s.device, shift);
    return HttpResponse.json(shift, { status: 201 });
  }),
];

export const handlers = [...iamHandlers, ...shiftHandlers];
