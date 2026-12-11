// Server tiruan setelan outlet (CORE_POS-005) mengikuti `@seduhin/contracts` (pos/tax-settings). Bukan sumber
// kebenaran: rentang, kunci optimistik atomik, audit, outbox, dan isolasi tenant diuji di API nyata.
import {
  DEFAULT_OUTLET_TAX_SETTINGS,
  PERMISSION,
  UpdateTaxSettingsRequestSchema,
  type TaxSettingsState,
} from '@seduhin/contracts';
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';

import { boCaller } from './backoffice';
import { fail, onReset } from './handlers';

/** Brand pemilik outlet (`A_SNP` → `A`). */
const OUTLET_TENANT = new Map<string, string>(
  Object.entries(I.outlet).map(([key, id]) => [id, key.charAt(0)]),
);
const taxState = new Map<string, TaxSettingsState>();
onReset(() => {
  taxState.clear();
});
const taxOf = (outletId: string) =>
  taxState.get(outletId) ?? { settings: { ...DEFAULT_OUTLET_TAX_SETTINGS }, version: 1 };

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
      return HttpResponse.json(next);
    },
  ),
];
