import { EVENT_REGISTRY } from '@seduhin/contracts';
import type { SseMessage } from '@seduhin/contracts';

import { publishedEvents } from '../outbox/index.js';
import type { Tx } from '../tenancy/with-tenant.js';
import { toSseMessage } from './sse-hub.js';

/** Catch-up > sekian baris (bukan selisih `seq`, yang boleh bolong) → `reset`. */
export const MAX_CATCH_UP_ROWS = 1000;
const PAGE = 500;

/** Kunci `Type@version` yang punya proyeksi `sse`: hanya ini yang dihitung dan dikirim. */
const SSE_KEYS = [...EVENT_REGISTRY].filter(([, d]) => d.sse !== undefined).map(([k]) => k);

export type CatchUp =
  | { readonly reset: true; readonly headSeq: number }
  | { readonly reset: false; readonly headSeq: number; readonly messages: SseMessage[] };

/**
 * Status awal stream di SATU transaksi `withTenant`: `headSeq` outlet, lalu event `seq > since` per halaman 500.
 * `since` kosong = mulai dari `headSeq` (tanpa catch-up). `since` > head atau > 1.000 baris → reset.
 */
export async function loadCatchUp(
  tx: Tx,
  outletId: string,
  since: number | undefined,
): Promise<CatchUp> {
  const headSeq = Number(await publishedEvents.headSeq(tx, outletId));
  if (since === undefined || since === headSeq) return { reset: false, headSeq, messages: [] };
  if (since > headSeq) return { reset: true, headSeq };
  const cap = MAX_CATCH_UP_ROWS + 1;
  if ((await publishedEvents.countAfter(tx, outletId, BigInt(since), SSE_KEYS, cap)) >= cap)
    return { reset: true, headSeq };

  const messages: SseMessage[] = [];
  let after = BigInt(since);
  for (;;) {
    const rows = await publishedEvents.pageAfter(tx, outletId, after, SSE_KEYS, PAGE);
    for (const r of rows) {
      const msg = toSseMessage(r);
      if (msg) messages.push(msg);
    }
    const last = rows.at(-1);
    if (!last || rows.length < PAGE) break;
    after = last.seq;
  }
  return { reset: false, headSeq, messages };
}
