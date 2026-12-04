import {
  CreateCashOrderResponseSchema,
  IDEMPOTENCY_KEY_HEADER,
  type CreateCashOrderResponse,
} from '@seduhin/contracts';
import { formatRupiah } from '@seduhin/ui';

import { api, ApiFailure, bearerAuth, NetworkFailure } from '../../lib/api';
import { saveReceiptSeq } from '../../lib/device';
import { commonErrorText } from '../../lib/error-text';
import { uuidv7 } from '../../lib/uuidv7';
import { emptyCart, resolveKey, type KeyState } from './cart';
import { cartStore } from './cart-store';

export type PaidOrder = CreateCashOrderResponse['order'];

/**
 * Tunai dinonaktifkan di outlet (422 `details.kind`). Belum ada di kontrak (diminta ke backend), jadi dicocokkan
 * dari kode mentah; ditolak pasti, bukan "coba lagi".
 */
const PAYMENT_METHOD_INACTIVE = 'PAYMENT_METHOD_INACTIVE';

/** Hasil belum pasti (kunci dipakai ulang): jaringan, timeout, 5xx, 401, IDEMPOTENCY_IN_PROGRESS. */
export function outcomeOf(e: unknown): KeyState {
  if (!(e instanceof ApiFailure)) return 'uncertain';
  if (e.code === PAYMENT_METHOD_INACTIVE) return 'rejected';
  if (e.status >= 500 || e.status === 401) return 'uncertain';
  return e.error?.code === 'IDEMPOTENCY_IN_PROGRESS' ? 'uncertain' : 'rejected';
}

let inFlight: Promise<PaidOrder> | null = null;

/** Bayar tunai. Ketuk ganda selama permintaan berjalan mengembalikan janji yang sama. */
export function payCash(): Promise<PaidOrder> {
  inFlight ??= send().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function send(): Promise<PaidOrder> {
  const pending = resolveKey(cartStore.get(), uuidv7);
  cartStore.update((c) => ({ ...c, pending }));
  // Kunci tersimpan sebelum dikirim: bila aplikasi tertutup, kiriman ulang memakai kunci yang sama.
  await cartStore.flush();
  try {
    const { order } = await api('/pos/orders', {
      method: 'POST',
      auth: bearerAuth(),
      body: JSON.parse(pending.body) as unknown,
      headers: { [IDEMPOTENCY_KEY_HEADER]: pending.key },
      schema: CreateCashOrderResponseSchema,
      timeoutMs: 20_000,
    });
    cartStore.update(emptyCart);
    await Promise.all([cartStore.flush(), saveReceiptSeq(order.receiptSeq)]);
    return order;
  } catch (e) {
    const reused = e instanceof ApiFailure && e.error?.code === 'IDEMPOTENCY_KEY_REUSED';
    // Kunci yang ditolak karena body berbeda tidak boleh dipakai lagi.
    cartStore.update((c) => ({
      ...c,
      pending: { ...pending, state: outcomeOf(e), body: reused ? '' : pending.body },
    }));
    throw e;
  }
}

/** Teks untuk kasir, dipetakan dari `code` (+ `details`). */
export function payErrorText(e: unknown): string {
  if (e instanceof NetworkFailure)
    return 'Belum ada jawaban server. Ketuk Bayar lagi (aman, tidak dobel).';
  const err = e instanceof ApiFailure ? e.error : null;
  if (err?.code === 'INSUFFICIENT_TENDER')
    return `Uang tunai kurang. Total dari server ${formatRupiah(err.details.payable)}.`;
  if (err?.code === 'VARIANT_NOT_FOUND')
    return 'Ada item yang tidak tersedia lagi. Hapus lalu coba lagi.';
  if (err?.code === 'NO_OPEN_SHIFT') return 'Shift belum dibuka. Buka shift dulu.';
  if (err?.code === 'FORBIDDEN') return 'Akun ini tidak punya izin menerima pembayaran.';
  if (e instanceof ApiFailure && e.code === PAYMENT_METHOD_INACTIVE)
    return 'Tunai dinonaktifkan di outlet ini. Hubungi pemilik.';
  if (err?.code === 'IDEMPOTENCY_KEY_REUSED')
    return 'Isi keranjang berubah saat pembayaran tertunda. Ketuk Bayar untuk kirim ulang.';
  if (err?.code === 'UNAUTHENTICATED') return 'Sesi berakhir. Masukkan PIN lalu ketuk Bayar lagi.';
  if (outcomeOf(e) === 'uncertain')
    return 'Pembayaran belum pasti. Ketuk Bayar lagi (aman, tidak dobel).';
  return commonErrorText(e);
}
