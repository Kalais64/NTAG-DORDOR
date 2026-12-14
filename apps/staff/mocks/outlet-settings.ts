// Server tiruan setelan outlet (CORE_POS-005, CORE_POS-006, CORE_IAM-009, CORE_SHIFT-002) mengikuti
// `@seduhin/contracts`. Bukan sumber kebenaran: rentang, kunci optimistik atomik, audit, dan isolasi tenant diuji di API nyata.
import {
  DEFAULT_OUTLET_TAX_SETTINGS,
  DEFAULT_PAYMENT_METHODS,
  DEFAULT_SHIFT_SETTINGS,
  EntityIdSchema,
  OutletProfileResponseSchema,
  paymentMethodAcceptsReference,
  PERMISSION,
  ShiftSettingsResponseSchema,
  UpdateOutletProfileRequestSchema,
  UpdatePaymentMethodRequestSchema,
  UpdateShiftSettingsRequestSchema,
  UpdateShiftSettingsResponseSchema,
  UpdateTaxSettingsRequestSchema,
  type OutletPaymentMethod,
  type OutletProfile,
  type OutletShiftSettings,
  type OutletStatus,
  type TaxSettingsState,
} from '@seduhin/contracts';
import { E1_IDS as I, E1_STAFF } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';

import { boCaller } from './backoffice';
import { fail, onReset } from './handlers';

/** Brand pemilik outlet (`A_SNP` → `A`). */
const OUTLET_TENANT = new Map<string, string>(
  Object.entries(I.outlet).map(([key, id]) => [id, key.charAt(0)]),
);

interface ProfileState {
  profile: OutletProfile;
  dayCutoffNext?: { value: string; from: string };
  recentlyChangedUntil?: string;
}

const DEFAULT_PROFILES: Record<string, OutletProfile> = {
  [I.outlet.A_SNP]: {
    name: E1_STAFF.A_SNP.outlet.name,
    npwpd: '31.234.567.8-012.000',
    receiptHeader: 'KOTA Coffee Senopati\nJl. Senopati No. 12, Jakarta',
    receiptFooter: 'Terima kasih sudah mampir!\nWi-Fi: KOTACoffee',
    timezone: E1_STAFF.A_SNP.outlet.timezone,
    dayCutoff: '04:00',
    status: 'active',
  },
  [I.outlet.A_KMG]: {
    name: E1_STAFF.A_KMG.outlet.name,
    npwpd: null,
    receiptHeader: 'KOTA Coffee Kemang',
    receiptFooter: 'Terima kasih!',
    timezone: E1_STAFF.A_KMG.outlet.timezone,
    dayCutoff: '04:00',
    status: 'active',
  },
  [I.outlet.B_SNP]: {
    name: E1_STAFF.B_SNP.outlet.name,
    npwpd: null,
    receiptHeader: 'KOTA Coffee Pettarani',
    receiptFooter: 'Terima kasih!',
    timezone: E1_STAFF.B_SNP.outlet.timezone,
    dayCutoff: '05:00',
    status: 'active',
  },
};

const taxState = new Map<string, TaxSettingsState>();
const paymentMethodState = new Map<string, OutletPaymentMethod[]>();
const profileState = new Map<string, ProfileState>();
const shiftState = new Map<string, OutletShiftSettings>();
onReset(() => {
  taxState.clear();
  paymentMethodState.clear();
  profileState.clear();
  shiftState.clear();
});
const taxOf = (outletId: string) =>
  taxState.get(outletId) ?? { settings: { ...DEFAULT_OUTLET_TAX_SETTINGS }, version: 1 };

const profileOf = (outletId: string): ProfileState => {
  let entry = profileState.get(outletId);
  if (!entry) {
    const base = DEFAULT_PROFILES[outletId] ?? {
      name: 'Outlet',
      npwpd: null,
      receiptHeader: '',
      receiptFooter: '',
      timezone: 'Asia/Jakarta' as const,
      dayCutoff: '04:00',
      status: 'active' as const,
    };
    entry = { profile: { ...base } };
    profileState.set(outletId, entry);
  }
  return entry;
};

const shiftOf = (outletId: string): OutletShiftSettings =>
  shiftState.get(outletId) ?? { ...DEFAULT_SHIFT_SETTINGS };

/** Tanggal usaha besok (`YYYY-MM-DD`) di zona waktu outlet (tiruan sederhana untuk `dayCutoffNext.from`). */
function tomorrowInZone(timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = Number(parts.find((p) => p.type === 'year')?.value ?? '2026');
  const m = Number(parts.find((p) => p.type === 'month')?.value ?? '12');
  const d = Number(parts.find((p) => p.type === 'day')?.value ?? '1');
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return next.toISOString().slice(0, 10);
}

const methodsOf = (outletId: string): OutletPaymentMethod[] => {
  let list = paymentMethodState.get(outletId);
  if (!list) {
    list = DEFAULT_PAYMENT_METHODS.map((m) => ({
      id: crypto.randomUUID(),
      code: m.code,
      kind: m.kind,
      label: m.label,
      isActive: m.isActive,
      requiresReference: m.requiresReference,
    }));
    paymentMethodState.set(outletId, list);
  }
  return list;
};

/** Orang lain menyimpan setelan pajak outlet ini (versi naik) → PUT berikutnya dari layar lama 409. */
export function bumpMockTaxSettings(outletId: string) {
  const cur = taxOf(outletId);
  taxState.set(outletId, { settings: { ...cur.settings, scBp: 700 }, version: cur.version + 1 });
}

/** Ubah status outlet tiruan (mis. `setup` untuk uji ganti zona waktu, CORE_IAM-009). */
export function setMockOutletStatus(outletId: string, status: OutletStatus) {
  const cur = profileOf(outletId);
  cur.profile = { ...cur.profile, status };
}

/** Tandai jam tutup hari baru berubah → PATCH `dayCutoff` berikutnya 409 `DAY_CUTOFF_RECENTLY_CHANGED`. */
export function setMockDayCutoffRecentlyChanged(outletId: string, availableFrom: string) {
  profileOf(outletId).recentlyChangedUntil = availableFrom;
}

/**
 * Guard tiruan `@PermissionScope({scope:'outlet'})` (CORE_IAM-010): outlet brand lain / tak dikenal → 404, outlet
 * yang tidak ditugaskan atau tanpa izin → 403.
 */
function guard(
  request: Request,
  outletId: string,
  permission: string,
  editPermission: string = PERMISSION.posSettingsManage,
) {
  const c = boCaller(request);
  if (c instanceof Response) return c;
  const mine = c.outlets.find((o) => o.id === outletId);
  if (!mine)
    return OUTLET_TENANT.get(outletId) === c.tenant ? fail('FORBIDDEN') : fail('NOT_FOUND');
  if (!mine.permissions.includes(PERMISSION.iamOutletSettingsView)) return fail('FORBIDDEN');
  if (!mine.permissions.includes(permission)) return fail('FORBIDDEN');
  return { canEdit: mine.permissions.includes(editPermission) };
}

const sameSettings = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

export const outletSettingsHandlers = [
  http.get<{ outletId: string }>('/api/outlets/:outletId/tax-settings', ({ request, params }) => {
    const g = guard(request, params.outletId, PERMISSION.iamOutletSettingsView);
    if (g instanceof Response) return g;
    return HttpResponse.json({ ...taxOf(params.outletId), canEdit: g.canEdit });
  }),

  http.put<{ outletId: string }>(
    '/api/outlets/:outletId/tax-settings',
    async ({ request, params }) => {
      const g = guard(request, params.outletId, PERMISSION.posSettingsManage);
      if (g instanceof Response) return g;
      const body = UpdateTaxSettingsRequestSchema.safeParse(await request.json());
      if (!body.success) return fail('VALIDATION', { issues: [] });
      const cur = taxOf(params.outletId);
      if (body.data.version !== cur.version) return fail('VERSION_CONFLICT', { current: cur });
      if (sameSettings(body.data.settings, cur.settings)) return HttpResponse.json(cur);
      const next = { settings: body.data.settings, version: cur.version + 1 };
      taxState.set(params.outletId, next);
      return HttpResponse.json(next);
    },
  ),

  http.get<{ outletId: string }>(
    '/api/outlets/:outletId/payment-methods',
    ({ request, params }) => {
      const g = guard(request, params.outletId, PERMISSION.iamOutletSettingsView);
      if (g instanceof Response) return g;
      return HttpResponse.json({
        methods: methodsOf(params.outletId).map((m) => ({ ...m })),
        canEdit: g.canEdit,
      });
    },
  ),

  http.patch<{ outletId: string; methodId: string }>(
    '/api/outlets/:outletId/payment-methods/:methodId',
    async ({ request, params }) => {
      const g = guard(request, params.outletId, PERMISSION.posSettingsManage);
      if (g instanceof Response) return g;
      const id = EntityIdSchema.safeParse(params.methodId);
      if (!id.success) return fail('NOT_FOUND');
      const body = UpdatePaymentMethodRequestSchema.safeParse(await request.json());
      if (!body.success) return fail('VALIDATION', { issues: [] });
      const list = methodsOf(params.outletId);
      const idx = list.findIndex((m) => m.id === id.data);
      const cur = list[idx];
      if (!cur) return fail('NOT_FOUND');
      if (cur.kind === 'cash' && body.data.isActive === false) return fail('CASH_ALWAYS_ACTIVE');
      if (body.data.requiresReference !== undefined && !paymentMethodAcceptsReference(cur.kind))
        return fail('NOT_APPLICABLE');
      const next: OutletPaymentMethod = {
        ...cur,
        isActive: body.data.isActive ?? cur.isActive,
        requiresReference: body.data.requiresReference ?? cur.requiresReference,
        label: body.data.label ?? cur.label,
      };
      list[idx] = next;
      return HttpResponse.json(next);
    },
  ),

  http.get<{ outletId: string }>('/api/outlets/:outletId/profile', ({ request, params }) => {
    const g = guard(
      request,
      params.outletId,
      PERMISSION.iamOutletSettingsView,
      PERMISSION.iamOutletManage,
    );
    if (g instanceof Response) return g;
    const cur = profileOf(params.outletId);
    return HttpResponse.json(
      OutletProfileResponseSchema.encode({
        profile: { ...cur.profile },
        ...(cur.dayCutoffNext ? { dayCutoffNext: { ...cur.dayCutoffNext } } : {}),
        canEdit: g.canEdit,
      }),
    );
  }),

  http.patch<{ outletId: string }>(
    '/api/outlets/:outletId/profile',
    async ({ request, params }) => {
      const g = guard(
        request,
        params.outletId,
        PERMISSION.iamOutletManage,
        PERMISSION.iamOutletManage,
      );
      if (g instanceof Response) return g;
      const body = UpdateOutletProfileRequestSchema.safeParse(await request.json());
      if (!body.success) return fail('VALIDATION', { issues: [] });
      const cur = profileOf(params.outletId);
      if (
        body.data.timezone !== undefined &&
        body.data.timezone !== cur.profile.timezone &&
        cur.profile.status !== 'setup'
      )
        return fail('OUTLET_NOT_IN_SETUP');
      if (body.data.dayCutoff !== undefined) {
        if (cur.recentlyChangedUntil && body.data.dayCutoff !== cur.profile.dayCutoff)
          return fail('DAY_CUTOFF_RECENTLY_CHANGED', { availableFrom: cur.recentlyChangedUntil });
        if (body.data.dayCutoff === cur.profile.dayCutoff) {
          delete cur.dayCutoffNext;
        } else {
          const tz = body.data.timezone ?? cur.profile.timezone;
          cur.dayCutoffNext = { value: body.data.dayCutoff, from: tomorrowInZone(tz) };
        }
      }
      cur.profile = {
        ...cur.profile,
        ...(body.data.name !== undefined && { name: body.data.name }),
        ...(body.data.npwpd !== undefined && { npwpd: body.data.npwpd }),
        ...(body.data.receiptHeader !== undefined && { receiptHeader: body.data.receiptHeader }),
        ...(body.data.receiptFooter !== undefined && { receiptFooter: body.data.receiptFooter }),
        ...(body.data.timezone !== undefined && { timezone: body.data.timezone }),
      };
      return HttpResponse.json(
        OutletProfileResponseSchema.encode({
          profile: { ...cur.profile },
          ...(cur.dayCutoffNext ? { dayCutoffNext: { ...cur.dayCutoffNext } } : {}),
          canEdit: g.canEdit,
        }),
      );
    },
  ),

  http.get<{ outletId: string }>('/api/outlets/:outletId/shift-settings', ({ request, params }) => {
    const g = guard(
      request,
      params.outletId,
      PERMISSION.iamOutletSettingsView,
      PERMISSION.shiftSettingsManage,
    );
    if (g instanceof Response) return g;
    return HttpResponse.json(
      ShiftSettingsResponseSchema.encode({
        settings: shiftOf(params.outletId),
        canEdit: g.canEdit,
      }),
    );
  }),

  http.put<{ outletId: string }>(
    '/api/outlets/:outletId/shift-settings',
    async ({ request, params }) => {
      const g = guard(
        request,
        params.outletId,
        PERMISSION.shiftSettingsManage,
        PERMISSION.shiftSettingsManage,
      );
      if (g instanceof Response) return g;
      const body = UpdateShiftSettingsRequestSchema.safeParse(await request.json());
      if (!body.success) return fail('VALIDATION', { issues: [] });
      shiftState.set(params.outletId, body.data);
      return HttpResponse.json(UpdateShiftSettingsResponseSchema.encode({ settings: body.data }));
    },
  ),
];
