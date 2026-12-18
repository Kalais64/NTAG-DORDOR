// CORE_CATALOG-001/004 + CORE_POS-002/007 tiruan: katalog (+ modifier, `catalogVersion`) dan order tunai idempoten.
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
  validateModifierSelection,
  type OutletTaxSettings,
  type PosProductSchema,
} from '@seduhin/contracts';
import { E1_CATALOG, E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';
import type { z } from 'zod';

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

const v7 = (s: string) => `01a22ee6-b000-7000-8000-${s.padStart(12, '0')}`;
/** ID produk bermodifier tiruan A·* (CORE_POS-007; fixture E1 di contracts tanpa modifier). */
export const MOCK_LATTE_IDS = {
  product: v7('a0f002'),
  medium: v7('a0e011'),
  large: v7('a0e012'),
  gSusu: v7('a09001'),
  freshMilk: v7('a08001'),
  oatMilk: v7('a08002'),
  almondMilk: v7('a08003'),
  gTopping: v7('a09002'),
  boba: v7('a08004'),
  jelly: v7('a08005'),
  whippedCream: v7('a08006'),
  gShot: v7('a09003'),
  extraShot: v7('a08007'),
} as const;
const M = MOCK_LATTE_IDS;
const opt = (id: string, name: string, priceDelta: number, isDefault = false) => ({
  id,
  name,
  priceDelta,
  isDefault,
});
const group = (id: string, name: string, min: number, max: number, perOption: number) => ({
  id,
  name,
  minSelect: min,
  maxSelect: max,
  maxQtyPerOption: perOption,
});
const MOCK_LATTE = {
  id: M.product,
  categoryId: I.catalogA.kopi,
  name: 'Caffè Latte',
  taxable: true,
  variants: [
    { id: M.medium, name: 'Medium', price: 32000, isDefault: true },
    { id: M.large, name: 'Large', price: 38000, isDefault: false },
  ],
  modifierGroups: [
    {
      ...group(M.gSusu, 'Susu', 1, 1, 1),
      options: [
        opt(M.freshMilk, 'Fresh Milk', 0, true),
        opt(M.oatMilk, 'Oat Milk', 8000),
        opt(M.almondMilk, 'Almond Milk', 8000),
      ],
    },
    {
      ...group(M.gTopping, 'Topping', 0, 2, 1),
      options: [
        opt(M.boba, 'Boba', 5000),
        opt(M.jelly, 'Jelly', 4000),
        opt(M.whippedCream, 'Whipped Cream', 6000),
      ],
    },
    { ...group(M.gShot, 'Ekstra Shot', 0, 2, 2), options: [opt(M.extraShot, 'Extra Shot', 6000)] },
  ],
} satisfies z.input<typeof PosProductSchema>;

type Wire = ReturnType<typeof CreateCashOrderResponseSchema.encode>;
const saved = new Map<string, { body: string; response: Wire }>();
const seq = new Map<DeviceKey, number>();
const taxOverrides = new Map<string, Partial<OutletTaxSettings>>();
/** Harga varian & `priceDelta` opsi per outlet (id → rupiah). */
const priceOverrides = new Map<string, Map<string, number>>();
const catalogBumps = new Map<string, number>();
/** Opsi modifier yang diarsipkan per outlet (hilang dari katalog → 422 `MODIFIER_SELECTION_INVALID`). */
const archivedOptions = new Map<string, Set<string>>();
onReset(() => {
  archivedOptions.clear();
  saved.clear();
  seq.clear();
  taxOverrides.clear();
  priceOverrides.clear();
  catalogBumps.clear();
});

const catalogOf = (outlet: OutletKey) => {
  const base = E1_CATALOG[outlet];
  const outletId = I.outlet[outlet];
  const taxPatch = taxOverrides.get(outletId);
  const prices = priceOverrides.get(outletId) ?? new Map<string, number>();
  const archived = archivedOptions.get(outletId) ?? new Set<string>();
  const products = outlet === 'B_SNP' ? base.products : [...base.products, MOCK_LATTE];
  return PosCatalogResponseSchema.parse({
    ...base,
    catalogVersion: base.catalogVersion + (catalogBumps.get(outletId) ?? 0),
    products: products.map((p) => ({
      ...p,
      variants: p.variants.map((v) => ({ ...v, price: prices.get(v.id) ?? v.price })),
      modifierGroups: p.modifierGroups.map((g) => ({
        ...g,
        options: g.options
          .filter((o) => !archived.has(o.id))
          .map((o) => ({ ...o, priceDelta: prices.get(o.id) ?? o.priceDelta })),
      })),
    })),
    taxSettings: taxPatch
      ? { ...base.taxSettings, ...taxPatch, version: base.taxSettings.version + 1 }
      : base.taxSettings,
  });
};

/** Ubah setelan pajak katalog POS outlet lalu kirim event SSE `TaxSettingsChanged` (QA-SIT01-01). */
export function setMockTaxSettings(outletId: string, patch: Partial<OutletTaxSettings>) {
  taxOverrides.set(outletId, { ...taxOverrides.get(outletId), ...patch });
  emitMockEvent(outletId, TAX_SETTINGS_CHANGED.type, { outletId });
}

/**
 * Ubah harga varian atau `priceDelta` opsi modifier (`catalogVersion` naik). `emit=false`: tanpa SSE `CatalogChanged`,
 * harga di POS basi sampai 409 `PRICE_CHANGED` (CORE_POS-007).
 */
export function setMockVariantPrice(outletId: string, id: string, price: number, emit = true) {
  const map = priceOverrides.get(outletId) ?? new Map<string, number>();
  map.set(id, price);
  priceOverrides.set(outletId, map);
  catalogBumps.set(outletId, (catalogBumps.get(outletId) ?? 0) + 1);
  if (emit) emitMockEvent(outletId, CATALOG_CHANGED.type, { outletId });
}

/** Arsipkan opsi modifier (`catalogVersion` naik). `emit=false`: tanpa SSE, keranjang POS masih memuat opsi itu. */
export function setMockOptionArchived(outletId: string, optionId: string, emit = true) {
  const set = archivedOptions.get(outletId) ?? new Set<string>();
  set.add(optionId);
  archivedOptions.set(outletId, set);
  catalogBumps.set(outletId, (catalogBumps.get(outletId) ?? 0) + 1);
  if (emit) emitMockEvent(outletId, CATALOG_CHANGED.type, { outletId });
}

/** Jumlah order yang benar-benar tercipta (untuk uji idempotensi). */
export const mockOrderCount = () => saved.size;

export const posHandlers = [
  http.get('/api/pos/catalog', ({ request }) => {
    const s = sessionFrom(request);
    if (s instanceof Response) return s;
    return HttpResponse.json(PosCatalogResponseSchema.encode(catalogOf(outletOf(s.device))));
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
    // Request strict: `priceDelta`/`unitPrice` di body → 400 VALIDATION (harga selalu dari katalog server).
    const req = CreateCashOrderRequestSchema.safeParse(JSON.parse(raw));
    if (!req.success)
      return fail('VALIDATION', {
        issues: req.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });

    const catalog = catalogOf(outletOf(s.device));
    const items = req.data.lines.map((l) => {
      const p = catalog.products.find((x) => x.variants.some((v) => v.id === l.variantId));
      return { ...l, p, v: p?.variants.find((v) => v.id === l.variantId) };
    });
    const missing = items.filter((i) => !i.v).map((i) => i.variantId);
    if (missing.length > 0) return fail('VARIANT_NOT_FOUND', { variantIds: missing });
    const issues = items.flatMap((i, n) =>
      validateModifierSelection(i.p?.modifierGroups ?? [], i.modifiers ?? [], n),
    );
    if (issues.length > 0) return fail('MODIFIER_SELECTION_INVALID', { issues });

    const settings = OutletTaxSettingsSchema.parse(
      Object.fromEntries(
        Object.keys(OutletTaxSettingsSchema.shape).map((k) => [
          k,
          catalog.taxSettings[k as keyof typeof catalog.taxSettings],
        ]),
      ),
    );
    // Salinan modifier urut katalog; `modifiersTotal` per unit, `gross` = (unitPrice + modifiersTotal) × qty.
    const lines = items.map((i, n) => {
      const qtyOf = new Map((i.modifiers ?? []).map((m) => [m.optionId, m.qty]));
      const modifiers = (i.p?.modifierGroups ?? []).flatMap((g) =>
        g.options.flatMap((o) => {
          const qty = qtyOf.get(o.id);
          return qty === undefined
            ? []
            : [
                {
                  optionId: o.id,
                  groupName: g.name,
                  optionName: o.name,
                  priceDelta: o.priceDelta,
                  qty,
                },
              ];
        }),
      );
      return {
        lineNo: n + 1,
        productName: i.p?.name ?? '',
        variantName: i.v?.name ?? '',
        unitPrice: i.v?.price ?? 0n,
        modifiersTotal: modifiers.reduce((sum, m) => sum + m.priceDelta * BigInt(m.qty), 0n),
        modifiers,
        qty: i.qty,
      };
    });
    const t = computeOrderTotals({
      lines: lines.map((l, n) => ({
        lineNo: l.lineNo,
        unitPrice: l.unitPrice + l.modifiersTotal,
        qty: String(l.qty),
        taxable: items[n]?.p?.taxable ?? true,
        itemDiscount: 0n,
      })),
      orderDiscount: 0n,
      settings,
    });
    const { rounding, payable } = applyCashRounding(t.total, settings, 'cash');
    // Urutan server: `expectedTotal` (409) diperiksa sebelum uang tunai (CORE_POS-007 AC2).
    const { expectedTotal } = req.data;
    if (expectedTotal !== undefined && expectedTotal !== payable)
      return fail('PRICE_CHANGED', {
        payable: Number(payable),
        catalogVersion: catalog.catalogVersion,
        taxSettingsVersion: catalog.taxSettings.version,
      });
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
