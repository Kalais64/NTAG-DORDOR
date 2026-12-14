// Server tiruan kelola staf (CORE_IAM-007) mengikuti `@seduhin/contracts` (iam/staff). Bukan sumber kebenaran:
// anti-eskalasi, `LAST_OWNER` berlock, pencabutan sesi, dan isolasi tenant diuji di API nyata.
import {
  CreateStaffRequestSchema,
  isWeakPin,
  PERMISSION,
  SetStaffPinRequestSchema,
  StaffAdminListResponseSchema,
  StaffSchema,
  UpdateStaffRequestSchema,
  type Staff,
} from '@seduhin/contracts';
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';

import { boCaller, MILA_ID } from './backoffice';
import { fail, onReset } from './handlers';

/** Kasir Budi (story AC2): ditugaskan SNP + KMG → di luar wewenang Manager SNP. */
export const BUDI_ID = '0193f000-0000-7000-8000-00000000a104';
type Row = Staff & { tenant: 'A' | 'B' };
const BASE = { status: 'active', hasPin: true, hasAccount: false } as const;
const row = (
  id: string,
  tenant: Row['tenant'],
  displayName: string,
  roleCode: Staff['roleCode'],
  outlets: Staff['outlets'],
  pinStatus: Staff['pinStatus'] = 'normal',
): Row => ({ ...BASE, id, tenant, displayName, roleCode, outlets, pinStatus });
const seed = () => [
  { ...row(I.user.Rina, 'A', 'Rina', 'owner', 'all'), hasAccount: true },
  { ...row(MILA_ID, 'A', 'Mila', 'manager', [I.outlet.A_SNP]), hasAccount: true },
  row(I.user.Sari, 'A', 'Sari', 'kasir', [I.outlet.A_SNP], 'reset_required'),
  row(I.user.Bima, 'A', 'Bima', 'barista', [I.outlet.A_SNP], 'locked'),
  row(I.user.Joko, 'A', 'Joko', 'kasir', [I.outlet.A_KMG], 'blocked'),
  row(BUDI_ID, 'A', 'Budi', 'kasir', [I.outlet.A_SNP, I.outlet.A_KMG]),
  row(I.userB.Andi, 'B', 'Andi', 'owner', 'all'),
  row(I.userB.Dewi, 'B', 'Dewi', 'kasir', [I.outlet.B_SNP]),
];
let rows = seed();
onReset(() => {
  rows = seed();
});

/** Ubah satu baris staf tiruan (uji keadaan yang tidak bisa dibuat lewat API). */
export function patchMockStaff(id: string, patch: Partial<Staff>) {
  const r = rows.find((x) => x.id === id);
  if (!r) throw new Error(`patchMockStaff: staf ${id} tidak ada di mock`);
  return Object.assign(r, patch);
}

function actor(request: Request) {
  const c = boCaller(request);
  if (c instanceof Response) return c;
  const p = c.outlets.filter((o) => o.permissions.includes(PERMISSION.iamStaffManage));
  if (p.length === 0) return fail('FORBIDDEN');
  const owner = p.some((o) => o.roleCode === 'owner');
  const inP = (id: string) => p.some((o) => o.id === id);
  /** Pangkat & outlet (lama dan baru) harus dalam wewenang aktor. */
  const may = ({ roleCode, outlets }: Pick<Staff, 'roleCode' | 'outlets'>) =>
    owner || (!/owner|manager/.test(roleCode) && outlets !== 'all' && outlets.every(inP));
  const visible = (r: Row) =>
    r.tenant === c.tenant && (owner || r.outlets === 'all' || r.outlets.some(inP));
  const find = (id: unknown) => rows.find((r) => r.id === id && r.tenant === c.tenant);
  return { tenant: c.tenant, selfId: c.userId, may, visible, find };
}

const nameTaken = (tenant: string, name: string, except?: string) =>
  rows.some(
    (r) =>
      r.tenant === tenant &&
      r.status === 'active' &&
      r.id !== except &&
      r.displayName.toLowerCase() === name.toLowerCase(),
  );

export const staffHandlers = [
  http.get('/api/iam/staff', ({ request }) => {
    const a = actor(request);
    if (a instanceof Response) return a;
    const staff = rows.filter(a.visible);
    staff.sort((x, y) => x.displayName.localeCompare(y.displayName));
    return HttpResponse.json(StaffAdminListResponseSchema.parse({ staff }));
  }),

  http.post('/api/iam/staff', async ({ request }) => {
    const a = actor(request);
    if (a instanceof Response) return a;
    const body = CreateStaffRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const b = body.data;
    if (!a.may(b)) return fail('FORBIDDEN');
    if (b.pin && isWeakPin(b.pin)) return fail('PIN_WEAK');
    if (nameTaken(a.tenant, b.displayName)) return fail('NAME_TAKEN');
    const { pin, ...rest } = b;
    const id = crypto.randomUUID();
    const r: Row = { ...BASE, ...rest, id, tenant: a.tenant, hasPin: !!pin, pinStatus: 'normal' };
    rows.push(r);
    return HttpResponse.json(StaffSchema.parse(r), { status: 201 });
  }),

  http.patch('/api/iam/staff/:id', async ({ request, params }) => {
    const a = actor(request);
    if (a instanceof Response) return a;
    const r = a.find(params.id);
    if (!r) return fail('NOT_FOUND');
    const body = UpdateStaffRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    const b = body.data;
    if (r.id === a.selfId && (b.roleCode ?? b.outlets ?? b.status))
      return fail('SELF_CHANGE_FORBIDDEN');
    const next = { ...r, ...b };
    if (r.id !== a.selfId && !(a.may(r) && a.may(next))) return fail('FORBIDDEN');
    if (next.status === 'active' && nameTaken(a.tenant, next.displayName, r.id))
      return fail('NAME_TAKEN');
    Object.assign(r, b);
    return HttpResponse.json(StaffSchema.parse(r));
  }),

  http.put('/api/iam/staff/:id/pin', async ({ request, params }) => {
    const a = actor(request);
    if (a instanceof Response) return a;
    const r = a.find(params.id);
    if (!r) return fail('NOT_FOUND');
    const body = SetStaffPinRequestSchema.safeParse(await request.json());
    if (!body.success) return fail('VALIDATION', { issues: [] });
    if (r.id !== a.selfId && !a.may(r)) return fail('FORBIDDEN');
    if (isWeakPin(body.data.pin)) return fail('PIN_WEAK');
    Object.assign(r, { hasPin: true, pinStatus: 'normal' });
    return new HttpResponse(null, { status: 204 });
  }),
];
