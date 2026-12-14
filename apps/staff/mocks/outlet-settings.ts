// Server tiruan setelan outlet (CORE_POS-005, CORE_POS-006) mengikuti `@seduhin/contracts` (pos/tax-settings,
// pos/payment-method). Bukan sumber kebenaran: rentang, kunci optimistik atomik, audit, dan isolasi tenant diuji di API nyata.
import {
  DEFAULT_OUTLET_TAX_SETTINGS,
  DEFAULT_PAYMENT_METHODS,
  EntityIdSchema,
  paymentMethodAcceptsReference,
  PERMISSION,
  UpdatePaymentMethodRequestSchema,
  UpdateTaxSettingsRequestSchema,
  type OutletPaymentMethod,
  type TaxSettingsState,
} from '@seduhin/contracts';
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';

import { boCaller } from './backoffice';
import { fail, onReset } from './handlers';
import { setMockTaxSettings } from './pos';

/** Brand pemilik outlet (`A_SNP` → `A`). */
const OUTLET_TENANT = new Map<string, string>(
  Object.entries(I.outlet).map(([key, id]) => [id, key.charAt(0)]),
);
const taxState = new Map<string, TaxSettingsState>();
const paymentMethodState = new Map<string, OutletPaymentMethod[]>();
onReset(() => {
  taxState.clear();
  paymentMethodState.clear();
});
const taxOf = (outletId: string) =>
  taxState.get(outletId) ?? { settings: { ...DEFAULT_OUTLET_TAX_SETTINGS }, version: 1 };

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

/**
 * Guard tiruan `@PermissionScope({scope:'outlet'})` (CORE_IAM-010): outlet brand lain / tak dikenal → 404, outlet
 * yang tidak ditugaskan atau tanpa izin → 403.
 */
function guard(request: Request, outletId: string, permission: string) {
  const c = boCaller(request);
  if (c instanceof Response) return c;
  const mine = c.outlets.find((o) => o.id === outletId);
  if (!mine)
    return OUTLET_TENANT.get(outletId) === c.tenant ? fail('FORBIDDEN') : fail('NOT_FOUND');
  if (!mine.permissions.includes(PERMISSION.iamOutletSettingsView)) return fail('FORBIDDEN');
  if (!mine.permissions.includes(permission)) return fail('FORBIDDEN');
  return { canEdit: mine.permissions.includes(PERMISSION.posSettingsManage) };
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
      setMockTaxSettings(params.outletId, body.data.settings);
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
];
