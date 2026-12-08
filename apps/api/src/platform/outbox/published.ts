import { sql } from 'drizzle-orm';

import type { Tx } from '../tenancy/with-tenant.js';

/** Event yang sudah terbit (`seq` terisi), dibaca untuk catch-up stream SSE (PLATFORM-008). */
export interface PublishedRow {
  readonly seq: bigint;
  readonly type: string;
  readonly version: number;
  readonly outletId: string | null;
  readonly occurredAt: Date;
  readonly payload: unknown;
}

// Tenant dari RLS (`withTenant` konteks token) + filter eksplisit; outlet = outlet token atau event level tenant.
const visible = (outletId: string) =>
  sql`tenant_id = platform.current_tenant_id() and seq is not null
      and (outlet_id = ${outletId} or outlet_id is null)`;
const ofKeys = (keys: readonly string[]) => sql`(type || '@' || version) in ${keys}`;

/**
 * Pembaca event terbit per outlet (indeks `outbox_event_stream_idx`). Hanya dipanggil di dalam `withTenant`.
 * `keys` = `Type@version` yang diminta (tidak boleh kosong).
 */
export const publishedEvents = {
  /** `seq` terbesar yang terlihat untuk outlet (event outlet + level tenant), bukan `seq` global; 0 bila kosong. */
  async headSeq(tx: Tx, outletId: string): Promise<bigint> {
    const r = await tx.execute<{ head: string }>(
      sql`select coalesce(max(seq), 0)::text as head from platform.outbox_event where ${visible(outletId)}`,
    );
    return BigInt(r.rows[0]?.head ?? 0);
  },

  /** Jumlah baris `seq > after`, berhenti menghitung di `cap` (cek murah "lebih dari N"). */
  async countAfter(
    tx: Tx,
    outletId: string,
    after: bigint,
    keys: readonly string[],
    cap: number,
  ): Promise<number> {
    const r = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from (select 1 from platform.outbox_event
           where ${visible(outletId)} and seq > ${String(after)}::bigint and ${ofKeys(keys)}
           limit ${cap}) x`,
    );
    return r.rows[0]?.n ?? 0;
  },

  /** Satu halaman `seq > after`, urut `seq` naik. */
  async pageAfter(
    tx: Tx,
    outletId: string,
    after: bigint,
    keys: readonly string[],
    limit: number,
  ): Promise<PublishedRow[]> {
    // `order by outbox_event.seq` (bigint), bukan alias teks `seq` (urutan leksikal: 100 < 99).
    const { rows } = await tx.execute<{
      seq: string;
      type: string;
      version: number;
      outletId: string | null;
      occurredAt: Date | string;
      payload: unknown;
    }>(
      sql`select seq::text as seq, type, version, outlet_id as "outletId", occurred_at as "occurredAt", payload
            from platform.outbox_event
           where ${visible(outletId)} and seq > ${String(after)}::bigint and ${ofKeys(keys)}
           order by outbox_event.seq limit ${limit}`,
    );
    return rows.map((r) => ({ ...r, seq: BigInt(r.seq), occurredAt: new Date(r.occurredAt) }));
  },
} as const;
