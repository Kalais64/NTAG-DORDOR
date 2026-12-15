// Logika keranjang murni (tanpa I/O). Harga final tetap dihitung server; ini hanya pratinjau.
import {
  applyCashRounding,
  computeOrderTotals,
  CreateCashOrderRequestSchema,
  type CreateCashOrderRequest,
  type PosCatalogResponse,
  type PosProduct,
  type PosVariant,
  type ServiceType,
  type TaxSettingsSnapshot,
} from '@seduhin/contracts';

export interface CartLine {
  variantId: string;
  productName: string;
  variantName: string;
  unitPrice: bigint;
  taxable: boolean;
  qty: number;
}

/** sending = permintaan berjalan; uncertain = hasil belum pasti; rejected = server menolak (4xx). */
export type KeyState = 'sending' | 'uncertain' | 'rejected';
export interface PendingKey {
  key: string;
  /** Body JSON persis yang dikirim dengan kunci ini. */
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

export function addVariant(cart: Cart, product: PosProduct, variant: PosVariant): Cart {
  const found = cart.lines.some((l) => l.variantId === variant.id);
  const lines = found
    ? cart.lines.map((l) => (l.variantId === variant.id ? { ...l, qty: l.qty + 1 } : l))
    : [
        ...cart.lines,
        {
          variantId: variant.id,
          productName: product.name,
          variantName: variant.name,
          unitPrice: variant.price,
          taxable: product.taxable,
          qty: 1,
        },
      ];
  return { ...cart, lines };
}

export function changeQty(cart: Cart, variantId: string, delta: number): Cart {
  const lines = cart.lines
    .map((l) => (l.variantId === variantId ? { ...l, qty: l.qty + delta } : l))
    .filter((l) => l.qty > 0);
  return { ...cart, lines };
}

/**
 * Baris yang baru ditambah atau jumlahnya berubah dari `prev` ke `next` (yang terakhir bila lebih dari satu);
 * null bila tidak ada (mis. baris dihapus atau keranjang dikosongkan). Dipakai layar kasir untuk menggulir ke
 * baris itu dan menyorotnya.
 */
export function changedLine(prev: readonly CartLine[], next: readonly CartLine[]): string | null {
  const before = new Map(prev.map((l) => [l.variantId, l.qty]));
  let found: string | null = null;
  for (const l of next) if (before.get(l.variantId) !== l.qty) found = l.variantId;
  return found;
}

/** Segarkan nama, harga, dan status pajak baris keranjang dari snapshot katalog terbaru (untuk pratinjau). */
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
    return {
      ...l,
      productName: found.product.name,
      variantName: found.variant.name,
      unitPrice: found.variant.price,
      taxable: found.product.taxable,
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
      unitPrice: l.unitPrice,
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

export function orderRequest(cart: Cart): CreateCashOrderRequest {
  const label = cart.label.trim();
  return {
    serviceType: cart.serviceType,
    ...(label !== '' && { label }),
    lines: cart.lines.map((l) => ({ variantId: l.variantId, qty: l.qty })),
    payment: { kind: 'cash', tendered: cart.tendered ?? 0n },
  };
}

/**
 * Aturan kunci idempotensi (CORE_POS-003): pakai ulang selama hasil belum pasti; setelah 4xx
 * pakai ulang hanya bila body sama persis, selain itu kunci baru.
 */
export function resolveKey(cart: Cart, mint: () => string): PendingKey {
  const body = JSON.stringify(CreateCashOrderRequestSchema.encode(orderRequest(cart)));
  const p = cart.pending;
  if (p && (p.state !== 'rejected' || p.body === body)) return { ...p, state: 'sending' };
  return { key: mint(), body, state: 'sending' };
}
