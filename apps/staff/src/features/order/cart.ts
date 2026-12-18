// Logika keranjang murni (tanpa I/O). Harga final tetap dihitung server; ini hanya pratinjau.
import {
  applyCashRounding,
  computeOrderTotals,
  CreateCashOrderRequestSchema,
  type CreateCashOrderRequest,
  type ModifierSelection,
  type OrderLineModifier,
  type PosCatalogResponse,
  type PosProduct,
  type PosVariant,
  type ServiceType,
  type TaxSettingsSnapshot,
} from '@seduhin/contracts';
import { formatRupiah } from '@seduhin/ui';

/** Bentuk = salinan modifier di nota (`OrderLineModifierSchema`); `priceDelta` di keranjang hanya pratinjau. */
export type CartModifier = OrderLineModifier;

export interface CartLine {
  key: string;
  variantId: string;
  productName: string;
  variantName: string;
  unitPrice: bigint;
  taxable: boolean;
  qty: number;
  modifiers: CartModifier[];
}

/** sending = permintaan berjalan; uncertain = hasil belum pasti; rejected = server menolak (4xx). */
export type KeyState = 'sending' | 'uncertain' | 'rejected';
export interface PendingKey {
  key: string;
  /**
   * Body JSON persis yang dikirim dengan kunci ini. Dikosongkan (`''`) setelah 422 IDEMPOTENCY_KEY_REUSED
   * atau 409 PRICE_CHANGED agar kiriman berikutnya pasti memakai kunci baru.
   */
  body: string;
  state: KeyState;
}
export interface Cart {
  lines: CartLine[];
  tendered: bigint | null;
  serviceType: ServiceType;
  label: string;
  pending: PendingKey | null;
}

export const emptyCart = (): Cart => ({
  lines: [],
  tendered: null,
  serviceType: 'take_away',
  label: '',
  pending: null,
});

/** Selama hasil pembayaran belum pasti, keranjang dikunci agar kunci lama tetap sah dipakai ulang. */
export const isLocked = (c: Cart) => c.pending !== null && c.pending.state !== 'rejected';

/** Kunci kanonik `(variantId, sorted optionId:qty)`; tanpa modifier = `variantId`. */
export function lineKey(
  variantId: string,
  modifiers: readonly { optionId: string; qty: number }[] = [],
): string {
  const canon = [...modifiers]
    .filter((m) => m.qty > 0)
    .sort((a, b) => (a.optionId < b.optionId ? -1 : a.optionId > b.optionId ? 1 : 0))
    .map((m) => `${m.optionId}:${String(m.qty)}`)
    .join(',');
  return canon === '' ? variantId : `${variantId}|${canon}`;
}

export const modifiersTotal = (mods: readonly Pick<CartModifier, 'priceDelta' | 'qty'>[]) =>
  mods.reduce((sum, m) => sum + m.priceDelta * BigInt(m.qty), 0n);

/** Ringkasan satu modifier di keranjang & nota (`+Rp0` cukup nama). */
export function formatModifierLabel(m: Pick<CartModifier, 'optionName' | 'priceDelta' | 'qty'>) {
  const base = m.qty > 1 ? `${m.optionName} ×${String(m.qty)}` : m.optionName;
  const delta = m.priceDelta * BigInt(m.qty);
  return delta > 0n ? `${base} (+${formatRupiah(delta)})` : base;
}

export function resolveCartModifiers(p: PosProduct, sel: ModifierSelection): CartModifier[] {
  if (sel.length === 0) return [];
  const qtyById = new Map(sel.map((s) => [s.optionId, s.qty]));
  return p.modifierGroups.flatMap((g) =>
    g.options.flatMap((o) => {
      const qty = qtyById.get(o.id) ?? 0;
      return qty > 0
        ? [{ optionId: o.id, groupName: g.name, optionName: o.name, priceDelta: o.priceDelta, qty }]
        : [];
    }),
  );
}

const makeLine = (p: PosProduct, v: PosVariant, mods: CartModifier[], qty = 1): CartLine => ({
  key: lineKey(v.id, mods),
  variantId: v.id,
  productName: p.name,
  variantName: v.name,
  unitPrice: v.price,
  taxable: p.taxable,
  qty,
  modifiers: mods,
});

export function addVariant(
  cart: Cart,
  product: PosProduct,
  variant: PosVariant,
  selection: ModifierSelection = [],
): Cart {
  const next = makeLine(product, variant, resolveCartModifiers(product, selection));
  const found = cart.lines.some((l) => l.key === next.key);
  const lines = found
    ? cart.lines.map((l) => (l.key === next.key ? { ...l, qty: l.qty + 1 } : l))
    : [...cart.lines, next];
  return { ...cart, lines };
}

/** Ubah varian/modifier baris keranjang; bila kombinasinya sudah ada, gabungkan jumlahnya. */
export function replaceLine(
  cart: Cart,
  oldKey: string,
  product: PosProduct,
  variant: PosVariant,
  selection: ModifierSelection,
): Cart {
  const cur = cart.lines.find((l) => l.key === oldKey);
  if (!cur) return cart;
  const next = makeLine(product, variant, resolveCartModifiers(product, selection), cur.qty);
  if (next.key !== oldKey && cart.lines.some((l) => l.key === next.key))
    return {
      ...cart,
      lines: cart.lines
        .filter((l) => l.key !== oldKey)
        .map((l) => (l.key === next.key ? { ...l, qty: l.qty + cur.qty } : l)),
    };
  return { ...cart, lines: cart.lines.map((l) => (l.key === oldKey ? next : l)) };
}

export function changeQty(cart: Cart, key: string, delta: number): Cart {
  const lines = cart.lines
    .map((l) => (l.key === key ? { ...l, qty: l.qty + delta } : l))
    .filter((l) => l.qty > 0);
  return { ...cart, lines };
}

/**
 * Kunci baris (`lineKey`) yang baru ditambah atau jumlahnya berubah dari `prev` ke `next` (yang terakhir bila
 * lebih dari satu); null bila tidak ada (mis. baris dihapus atau keranjang dikosongkan). Dipakai layar kasir
 * untuk menggulir ke baris itu dan menyorotnya.
 */
export function changedLine(prev: readonly CartLine[], next: readonly CartLine[]): string | null {
  const before = new Map(prev.map((l) => [l.key, l.qty]));
  let found: string | null = null;
  for (const l of next) if (before.get(l.key) !== l.qty) found = l.key;
  return found;
}

/** Segarkan nama, harga varian/opsi, dan status pajak baris keranjang dari snapshot katalog terbaru. */
export function syncCartLines(
  lines: readonly CartLine[],
  catalog: PosCatalogResponse,
): readonly CartLine[] {
  if (lines.length === 0) return lines;
  const byVariant = new Map<string, { product: PosProduct; variant: PosVariant }>();
  for (const product of catalog.products)
    for (const variant of product.variants) byVariant.set(variant.id, { product, variant });
  return lines.map((l) => {
    const found = byVariant.get(l.variantId);
    if (!found) return l;
    const opts = new Map(
      found.product.modifierGroups.flatMap((g) =>
        g.options.map((o) => [o.id, [g.name, o] as const]),
      ),
    );
    return {
      ...l,
      productName: found.product.name,
      variantName: found.variant.name,
      unitPrice: found.variant.price,
      taxable: found.product.taxable,
      modifiers: l.modifiers.map((m) => {
        const f = opts.get(m.optionId);
        return f
          ? { ...m, groupName: f[0], optionName: f[1].name, priceDelta: f[1].priceDelta }
          : m;
      }),
    };
  });
}

/** Pratinjau total memakai fungsi domain kontrak yang sama dengan server (CORE_POS-001). */
export function previewTotals(lines: readonly CartLine[], tax: TaxSettingsSnapshot) {
  if (lines.length === 0) return null;
  const { priceIncludesTax, taxBp, scBp, scBase, taxOnServiceCharge } = tax;
  const { cashRoundingMode, cashRoundingUnit } = tax;
  const settings = {
    priceIncludesTax,
    taxBp,
    scBp,
    scBase,
    taxOnServiceCharge,
    cashRoundingMode,
    cashRoundingUnit,
  };
  const r = computeOrderTotals({
    lines: lines.map((l, i) => ({
      lineNo: i + 1,
      unitPrice: l.unitPrice + modifiersTotal(l.modifiers),
      qty: String(l.qty),
      taxable: l.taxable,
      itemDiscount: 0n,
    })),
    orderDiscount: 0n,
    settings,
  });
  const cash = applyCashRounding(r.total, settings, 'cash');
  return { ...r, rounding: cash.rounding, payable: cash.payable };
}

export function orderRequest(cart: Cart, expectedTotal?: bigint): CreateCashOrderRequest {
  const label = cart.label.trim();
  return {
    serviceType: cart.serviceType,
    ...(label !== '' && { label }),
    lines: cart.lines.map((l) => ({
      variantId: l.variantId,
      qty: l.qty,
      ...(l.modifiers.length > 0 && {
        modifiers: l.modifiers.map(({ optionId, qty }) => ({ optionId, qty })),
      }),
    })),
    ...(expectedTotal !== undefined && { expectedTotal }),
    payment: { kind: 'cash', tendered: cart.tendered ?? 0n },
  };
}

/**
 * Aturan kunci idempotensi (CORE_POS-003): pakai ulang selama hasil belum pasti; setelah 4xx
 * pakai ulang hanya bila body sama persis (termasuk modifier & `expectedTotal`), selain itu kunci baru.
 */
export function resolveKey(cart: Cart, mint: () => string, expectedTotal?: bigint): PendingKey {
  const body = JSON.stringify(
    CreateCashOrderRequestSchema.encode(orderRequest(cart, expectedTotal)),
  );
  const p = cart.pending;
  if (p && (p.state !== 'rejected' || p.body === body)) return { ...p, state: 'sending' };
  return { key: mint(), body, state: 'sending' };
}
