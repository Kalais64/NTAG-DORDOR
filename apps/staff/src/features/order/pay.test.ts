// @vitest-environment jsdom
import { IDEMPOTENCY_KEY_HEADER, PosCatalogResponseSchema, ShiftSchema } from '@seduhin/contracts';
import { E1_CATALOG, E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { expireMockRefresh, expireMockSessions } from '../../../mocks/handlers';
import { mockServer } from '../../../mocks/node';
import { mockOrderCount } from '../../../mocks/pos';
import { loginAs } from '../../../test/harness';
import { api, ApiFailure, bearerAuth, NetworkFailure, ResponseMismatch } from '../../lib/api';
import { getDevice } from '../../lib/device';
import { session } from '../../lib/session';
import { uuidv7 } from '../../lib/uuidv7';
import { addVariant } from './cart';
import { cartStore } from './cart-store';
import { payCash, payErrorText } from './pay';

const sari = () => loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');

/** Login Sari, buka shift, isi 1 Medium + 1 Large dan tunai Rp100.000 (total Rp80.500). */
async function readyCart() {
  await sari();
  await api('/shifts/open', {
    method: 'POST',
    auth: bearerAuth(),
    body: { id: uuidv7() },
    schema: ShiftSchema,
  });
  const p = PosCatalogResponseSchema.parse(E1_CATALOG.A_SNP).products[0];
  if (!p) throw new Error('fixture kosong');
  for (const v of p.variants) cartStore.update((c) => addVariant(c, p, v));
  cartStore.update((c) => ({ ...c, tendered: 100000n }));
}

/** Rekam header Idempotency-Key setiap POST /pos/orders lalu teruskan ke handler mock. */
function recordKeys() {
  const keys: (string | null)[] = [];
  mockServer.use(
    http.post('/api/pos/orders', ({ request }) => {
      keys.push(request.headers.get(IDEMPOTENCY_KEY_HEADER));
    }),
  );
  return keys;
}

describe('bayar tunai [CORE_POS-003]', () => {
  beforeEach(readyCart);

  it('AC2: sukses → nota SNP-K1-0001, kembalian Rp19.500, keranjang kosong, receiptSeq 1 tersimpan', async () => {
    const order = await payCash();
    expect(order.receiptNo).toBe('SNP-K1-0001');
    expect(order.payment.change).toBe(19500n);
    expect(order.totals.grandTotal).toBe(80500n);
    expect(cartStore.get().lines).toHaveLength(0);
    expect(cartStore.get().pending).toBeNull();
    expect((await getDevice())?.lastReceiptSeq).toBe(1);
  });

  it('AC3: ketuk ganda → satu kunci, satu order', async () => {
    const keys = recordKeys();
    const [a, b] = await Promise.all([payCash(), payCash()]);
    expect(a.id).toBe(b.id);
    expect(new Set(keys).size).toBe(1);
    expect(mockOrderCount()).toBe(1);
  });

  it('AC3: 5xx lalu coba lagi → kunci sama, satu order', async () => {
    mockServer.use(
      http.post(
        '/api/pos/orders',
        () => HttpResponse.json({ code: 'INTERNAL', message: 'x' }, { status: 500 }),
        { once: true },
      ),
    );
    const keys = recordKeys(); // didaftarkan terakhir → dijalankan pertama
    await expect(payCash()).rejects.toBeInstanceOf(ApiFailure);
    expect(cartStore.get().pending?.state).toBe('uncertain');
    await payCash();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(mockOrderCount()).toBe(1);
  });

  it('AC3: jaringan putus / respons tak terbaca lalu coba lagi → kunci sama, satu order', async () => {
    mockServer.use(
      http.post('/api/pos/orders', () => HttpResponse.error(), { once: true }),
      // Order tercipta di server tetapi respons tidak cocok kontrak → hasil belum pasti.
      http.post('/api/pos/orders', () => HttpResponse.json({ order: {} }, { status: 201 }), {
        once: true,
      }),
    );
    const keys = recordKeys();
    const e = await payCash().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NetworkFailure);
    expect(payErrorText(e)).toMatch(/aman, tidak dobel/);
    await expect(payCash()).rejects.toBeInstanceOf(ResponseMismatch);
    expect(cartStore.get().pending?.state).toBe('uncertain');
    const order = await payCash();
    expect(order.receiptNo).toBe('SNP-K1-0001');
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(mockOrderCount()).toBe(1);
  });

  it('AC3: 422 INSUFFICIENT_TENDER → tanpa perubahan kunci lama, uang diubah kunci baru', async () => {
    const reject = () =>
      HttpResponse.json(
        { code: 'INSUFFICIENT_TENDER', message: 'x', details: { payable: 80500 } },
        { status: 422 },
      );
    mockServer.use(
      http.post('/api/pos/orders', reject, { once: true }),
      http.post('/api/pos/orders', reject, { once: true }),
    );
    const keys = recordKeys();
    const e = await payCash().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiFailure);
    expect(payErrorText(e)).toBe('Uang tunai kurang. Total dari server Rp80.500.');
    expect(cartStore.get().pending?.state).toBe('rejected');
    await expect(payCash()).rejects.toBeInstanceOf(ApiFailure);

    cartStore.update((c) => ({ ...c, tendered: 150000n }));
    const order = await payCash();
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(order.payment.change).toBe(69500n);
  });

  it('PAYMENT_METHOD_INACTIVE (422 / bahkan 5xx) → ditolak pasti, pesan khusus, bukan "coba lagi"', async () => {
    for (const status of [422, 500]) {
      mockServer.use(
        http.post(
          '/api/pos/orders',
          () =>
            HttpResponse.json(
              { code: 'PAYMENT_METHOD_INACTIVE', message: 'x', details: { kind: 'cash' } },
              { status },
            ),
          { once: true },
        ),
      );
      const e = await payCash().catch((x: unknown) => x);
      expect(payErrorText(e)).toBe('Tunai dinonaktifkan di outlet ini. Hubungi pemilik.');
      expect(cartStore.get().pending?.state).toBe('rejected');
    }
    expect(mockOrderCount()).toBe(0);
  });

  it('CORE_POS-004: 409 OUTLET_NOT_READY → ditolak pasti (bukan antrean/coba lagi), pesan hubungi pemilik', async () => {
    mockServer.use(
      http.post(
        '/api/pos/orders',
        () => HttpResponse.json({ code: 'OUTLET_NOT_READY', message: 'x' }, { status: 409 }),
        { once: true },
      ),
    );
    const keys = recordKeys(); // didaftarkan terakhir → dijalankan pertama
    const e = await payCash().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiFailure);
    expect(payErrorText(e)).toBe(
      'Outlet belum siap dipakai. Hubungi pemilik untuk menyelesaikan pengaturan outlet.',
    );
    expect(cartStore.get().pending?.state).toBe('rejected');
    expect(keys).toHaveLength(1);
    expect(mockOrderCount()).toBe(0);
  });

  it('PLATFORM-005: token habis → refresh diam-diam, bayar diulang sekali dengan kunci yang sama', async () => {
    const keys = recordKeys();
    expireMockSessions();
    const order = await payCash();
    expect(order.receiptNo).toBe('SNP-K1-0001');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(session.get()?.user.displayName).toBe('Sari');
    expect(mockOrderCount()).toBe(1);
  });

  it('AC4: token habis (401) dan refresh ditolak → login PIN ulang, keranjang & kunci sama tetap ada dan dipakai', async () => {
    const keys = recordKeys();
    expireMockSessions();
    expireMockRefresh();
    await expect(payCash()).rejects.toBeInstanceOf(ApiFailure);
    expect(session.get()).toBeNull();
    const pendingKey = cartStore.get().pending?.key;

    // Muat ulang dari IndexedDB (seperti halaman dimuat ulang) lalu login PIN lagi.
    const restored = await cartStore.load();
    expect(restored.lines).toHaveLength(2);
    expect(restored.tendered).toBe(100000n);
    expect(restored.pending?.key).toBe(pendingKey);
    await sari();

    const order = await payCash();
    expect(keys).toEqual([pendingKey, pendingKey]);
    expect(order.receiptNo).toBe('SNP-K1-0001');
  });
});
