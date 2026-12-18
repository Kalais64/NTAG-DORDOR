import { useSyncExternalStore } from 'react';

import { db } from '../../lib/device';
import { emptyCart, lineKey, type Cart, type CartModifier } from './cart';

// Keranjang di memori + ditulis ke IndexedDB per perangkat, sehingga tetap ada setelah token PIN
// habis, login ulang, atau muat ulang halaman. Uang disimpan sebagai string desimal.
// Migrasi CORE_POS-007: baris lama tanpa `modifiers`/`key` dibaca sebagai `[]` dan `lineKey(variantId)`.

type StoredModifier = Omit<CartModifier, 'priceDelta'> & { priceDelta: string };
type StoredLine = Omit<Cart['lines'][number], 'unitPrice' | 'modifiers' | 'key'> & {
  key?: string;
  unitPrice: string;
  modifiers?: StoredModifier[];
};
type Stored = Omit<Cart, 'lines' | 'tendered'> & {
  lines: StoredLine[];
  tendered: string | null;
};

const serialize = (c: Cart): string =>
  JSON.stringify({
    ...c,
    lines: c.lines.map((l) => ({
      ...l,
      unitPrice: l.unitPrice.toString(),
      modifiers: l.modifiers.map((m) => ({ ...m, priceDelta: m.priceDelta.toString() })),
    })),
    tendered: c.tendered?.toString() ?? null,
  } satisfies Stored);

function deserialize(text: string): Cart {
  const s = JSON.parse(text) as Stored;
  return {
    ...s,
    lines: s.lines.map((l) => {
      const modifiers = (l.modifiers ?? []).map((m) => ({
        ...m,
        priceDelta: BigInt(m.priceDelta),
      }));
      return {
        ...l,
        key: l.key ?? lineKey(l.variantId, modifiers),
        unitPrice: BigInt(l.unitPrice),
        modifiers,
      };
    }),
    tendered: s.tendered === null ? null : BigInt(s.tendered),
    // Aplikasi tertutup saat mengirim → hasilnya belum pasti, kunci tetap dipakai ulang.
    pending: s.pending && {
      ...s.pending,
      state: s.pending.state === 'sending' ? 'uncertain' : s.pending.state,
    },
  };
}

let state: Cart = emptyCart();
let writes: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();

export const cartStore = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
  update: (fn: (c: Cart) => Cart): void => {
    state = fn(state);
    for (const l of listeners) l();
    const snapshot = serialize(state);
    writes = writes
      .then(() => db.cart.put({ id: 'current', data: snapshot }))
      .catch(() => undefined);
  },
  /** Tunggu semua tulisan IndexedDB selesai. */
  flush: () => writes,
  /** Baca ulang dari IndexedDB (awal aplikasi, setelah ganti perangkat). */
  load: async () => {
    await writes;
    const row = await db.cart.get('current');
    state = row ? deserialize(row.data) : emptyCart();
    for (const l of listeners) l();
    return state;
  },
};

export const useCart = () => useSyncExternalStore(cartStore.subscribe, cartStore.get);
