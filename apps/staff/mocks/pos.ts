// CORE_CATALOG-001 + CORE_POS-002 tiruan: katalog per outlet dan order tunai idempoten.
import {
  applyCashRounding,
  CATALOG_CHANGED,
  computeOrderTotals,
  CreateCashOrderRequestSchema,
  CreateCashOrderResponseSchema,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
  OutletTaxSettingsSchema,
  PosCatalogResponseSchema,
  TAX_SETTINGS_CHANGED,
  UuidV7Schema,
  type OutletTaxSettings,
} from '@seduhin/contracts';
import { E1_CATALOG, E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';

import {
  emitMockEvent,
  fail,
  mockShiftOf,
  onReset,
  outletOf,
  sessionFrom,
  type DeviceKey,
  type OutletKey,
} from './handlers';

type Wire = ReturnType<typeof CreateCashOrderResponseSchema.encode>;
const saved = new Map<string, { body: string; response: Wire }>();
const seq = new Map<DeviceKey, number>();
const taxOverrides = new Map<string, Partial<OutletTaxSettings>>();
const priceOverrides = new Map<string, Map<string, number>>();
onReset(() => {
  saved.clear();
  seq.clear();
  taxOverrides.clear();
  priceOverrides.clear();
});

const catalogWireOf = (outlet: OutletKey) => {
  const base = E1_CATALOG[outlet];
  const outletId = I.outlet[outlet];
  const taxPatch = taxOverrides.get(outletId);
  const prices = priceOverrides.get(outletId);
  return {
    ...base,
    products: prices
      ? base.products.map((p) => ({
          ...p,
          variants: p.variants.map((v) => ({ ...v, price: prices.get(v.id) ?? v.price })),
        }))
      : base.products,
    taxSettings: taxPatch
      ? { ...base.taxSettings, ...taxPatch, version: base.taxSettings.version + 1 }
      : base.taxSettings,
  };
};

/** Ubah setelan pajak katalog POS outlet lalu kirim event SSE `TaxSettingsChanged` (QA-SIT01-01). */
export function setMockTaxSettings(outletId: string, patch: Partial<OutletTaxSettings>) {
  taxOverrides.set(outletId, { ...taxOverrides.get(outletId), ...patch });
  emitMockEvent(outletId, TAX_SETTINGS_CHANGED.type, { outletId });
}

/** Ubah harga varian di katalog POS outlet lalu kirim event SSE `CatalogChanged`. */
export function setMockVariantPrice(outletId: string, variantId: string, price: number) {
  const map = priceOverrides.get(outletId) ?? new Map<string, number>();
  map.set(variantId, price);
  priceOverrides.set(outletId, map);
  emitMockEvent(outletId, CATALOG_CHANGED.type, { outletId });
}

/** Jumlah order yang benar-benar tercipta (untuk uji idempotensi). */
export const mockOrderCount = () => saved.size;

export const posHandlers = [
  http.get('/api/pos/catalog', ({ request }) => {
    const s = sessionFrom(request);
    return s instanceof Response ? s : HttpResponse.json(catalogWireOf(outletOf(s.device)));
  }),

  http.post('/api/pos/orders', async ({ request }) => {
    const s = sessionFrom(request);
    if (s instanceof Response) return s;
    if (!s.permissions.includes('pos.payment.cash')) return fail('FORBIDDEN');
    const key = request.headers.get(IDEMPOTENCY_KEY_HEADER) ?? '';
    if (!UuidV7Schema.safeParse(key).success) return fail('IDEMPOTENCY_KEY_INVALID');
    const raw = await request.text();
    const prev = saved.get(`${s.device.charAt(0)}:${key}`);
    if (prev) {
      if (prev.body !== raw) return fail('IDEMPOTENCY_KEY_REUSED');
      return HttpResponse.json(prev.response, {
        headers: { [IDEMPOTENT_REPLAYED_HEADER]: 'true' },
      });
    }
    const shift = mockShiftOf(s.device);
    if (!shift) return fail('NO_OPEN_SHIFT');
    const req = CreateCashOrderRequestSchema.safeParse(JSON.parse(raw));
    if (!req.success) return fail('VALIDATION', { issues: [] });

    const catalog = PosCatalogResponseSchema.parse(catalogWireOf(outletOf(s.device)));
    const items = req.data.lines.map((l) => {
      const p = catalog.products.find((x) => x.variants.some((v) => v.id === l.variantId));
      return { ...l, p, v: p?.variants.find((v) => v.id === l.variantId) };
    });
    const missing = items.filter((i) => !i.v).map((i) => i.variantId);
    if (missing.length > 0) return fail('VARIANT_NOT_FOUND', { variantIds: missing });

    const settings = OutletTaxSettingsSchema.parse(
      Object.fromEntries(
        Object.keys(OutletTaxSettingsSchema.shape).map((k) => [
          k,
          catalog.taxSettings[k as keyof typeof catalog.taxSettings],
        ]),
      ),
    );
    const lines = items.map((i, n) => ({
      lineNo: n + 1,
      productName: i.p?.name ?? '',
      variantName: i.v?.name ?? '',
      unitPrice: i.v?.price ?? 0n,
      qty: i.qty,
    }));
    const t = computeOrderTotals({
      lines: items.map((i, n) => ({
        lineNo: n + 1,
        unitPrice: i.v?.price ?? 0n,
        qty: String(i.qty),
        taxable: i.p?.taxable ?? true,
        itemDiscount: 0n,
      })),
      orderDiscount: 0n,
      settings,
    });
    const { rounding, payable } = applyCashRounding(t.total, settings, 'cash');
    const tendered = req.data.payment.tendered;
    if (tendered < payable) return fail('INSUFFICIENT_TENDER', { payable: Number(payable) });

    const n = (seq.get(s.device) ?? 0) + 1;
    seq.set(s.device, n);
    const [, outletCode = '', deviceCode = ''] = s.device.split('_');
    const response = CreateCashOrderResponseSchema.encode({
      order: {
        id: crypto.randomUUID(),
        receiptNo: `${outletCode}-${deviceCode}-${String(n).padStart(4, '0')}`,
        receiptSeq: n,
        status: 'paid',
        businessDate: String(shift.businessDate),
        serviceType: req.data.serviceType,
        label: req.data.label ?? null,
        lines: lines.map((l, i) => {
          const priced = t.lines[i] ?? { gross: 0n, discount: 0n, net: 0n };
          return { ...l, gross: priced.gross, discount: priced.discount, net: priced.net };
        }),
        totals: {
          gross: t.grossTotal,
          discount: t.discountTotal,
          net: t.netTotal,
          taxableNet: t.taxableNetTotal,
          serviceCharge: t.serviceCharge,
          tax: t.taxTotal,
          rounding,
          grandTotal: payable,
          paid: payable,
        },
        taxSnapshot: catalog.taxSettings,
        payment: { id: crypto.randomUUID(), amount: payable, tendered, change: tendered - payable },
        createdAt: new Date().toISOString(),
      },
    });
    saved.set(`${s.device.charAt(0)}:${key}`, { body: raw, response });
    return HttpResponse.json(response, { status: 201 });
  }),
];
