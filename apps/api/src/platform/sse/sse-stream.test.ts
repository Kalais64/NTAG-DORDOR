import { EventEmitter } from 'node:events';

import { SSE_HEARTBEAT_MS } from '@seduhin/contracts';
import type { SseMessage } from '@seduhin/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_STREAMS_PER_DEVICE, SseHub, toSseMessage } from './sse-hub.js';
import { DEFAULT_SSE_OPTIONS, SseStream, closeOnDisconnect } from './sse-stream.js';
import type { SseSink, SseStreamHooks } from './sse-stream.js';

const T = { A: '0193a1b2-0000-7000-8000-00000000000a', B: '0193a1b2-0000-7000-8000-00000000000b' };
const O = {
  SNP: '0193a1b2-0000-7000-8000-0000000000a1',
  KMG: '0193a1b2-0000-7000-8000-0000000000a2',
};
const ORDER = '0193a1b2-0000-7000-8000-0000000000f1';

class FakeSink extends EventEmitter implements SseSink {
  chunks: string[] = [];
  ended = false;
  destroyed = false;
  writableLength = 0;
  accept = true;
  write(chunk: string): boolean {
    this.chunks.push(chunk);
    if (!this.accept) this.writableLength += chunk.length;
    return this.accept;
  }
  end(): void {
    this.ended = true;
  }
  destroy(): void {
    this.destroyed = true;
  }
  seqs(): number[] {
    return this.chunks.flatMap((c) => /^id: (\d+)/.exec(c)?.[1] ?? []).map(Number);
  }
}

const msg = (seq: number, outletId: string | null = O.SNP): SseMessage => ({
  seq,
  type: 'OrderPaid',
  v: 1,
  outletId,
  occurredAt: '2026-12-02T01:05:00.000Z',
  ref: { orderId: ORDER },
});

function open(over: Partial<SseStreamHooks> & { deviceId?: string; outletId?: string } = {}) {
  const sink = new FakeSink();
  const hooks: SseStreamHooks = {
    revalidate: () => Promise.resolve(true),
    onClose: () => undefined,
    ...over,
  };
  const id = { tenantId: T.A, outletId: over.outletId ?? O.SNP, deviceId: over.deviceId ?? 'K1' };
  return { sink, stream: new SseStream(id, sink, DEFAULT_SSE_OPTIONS, hooks) };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('SseStream (PLATFORM-008)', () => {
  it('format SSE: id = seq, event = type, data = pesan tipis; event live ditahan selama catch-up lalu dedup', () => {
    const { sink, stream } = open();
    stream.control('hello', { headSeq: 10 });
    stream.push(msg(13)); // terbit saat catch-up berjalan (juga terbaca dari DB)
    stream.push(msg(14));
    expect(sink.seqs()).toEqual([]);
    for (const s of [11, 12, 13]) stream.send(msg(s));
    stream.goLive(13);
    stream.push(msg(14)); // duplikat
    stream.push(msg(15));
    expect(sink.seqs()).toEqual([11, 12, 13, 14, 15]);
    expect(sink.chunks[0]).toBe('event: hello\ndata: {"headSeq":10}\n\n');
    expect(sink.chunks[1]).toBe(`id: 11\nevent: OrderPaid\ndata: ${JSON.stringify(msg(11))}\n\n`);
  });

  it('heartbeat `: hb` tiap 25 dtk (jam palsu) + cek ulang status; tidak sah → ditutup', async () => {
    let valid = true;
    const revalidate = vi.fn(() => Promise.resolve(valid));
    const onClose = vi.fn();
    const { sink, stream } = open({ revalidate, onClose });
    stream.start();
    stream.goLive(0);
    await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_MS - 1);
    expect(sink.chunks).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sink.chunks).toEqual([': hb\n\n']);
    expect(revalidate).toHaveBeenCalledTimes(1);
    valid = false;
    await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_MS);
    expect(stream.closedBy).toBe('revoked');
    expect(sink.ended).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_MS * 3);
    expect(sink.chunks).toHaveLength(2); // timer dibersihkan
  });

  it('cek ulang gagal (DB) → ditutup; stream Bearer ditutup saat exp', async () => {
    const failing = open({ revalidate: () => Promise.reject(new Error('db')) });
    failing.stream.start();
    await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_MS);
    expect(failing.stream.closedBy).toBe('revoked');

    const bearer = open({ expiresInMs: 60_000 });
    bearer.stream.start();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(bearer.stream.closedBy).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(bearer.stream.closedBy).toBe('expired');
  });

  it('back-pressure: tanpa drain dalam 2 heartbeat → diputus; drain datang → tetap hidup', async () => {
    const slow = open();
    slow.stream.start();
    slow.stream.goLive(0);
    slow.sink.accept = false;
    slow.stream.push(msg(1));
    await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_MS);
    expect(slow.stream.closedBy).toBeUndefined();
    await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_MS);
    expect(slow.stream.closedBy).toBe('backpressure');
    expect(slow.sink.destroyed).toBe(true);

    const ok = open();
    ok.stream.start();
    ok.stream.goLive(0);
    ok.sink.accept = false;
    ok.stream.push(msg(1));
    ok.sink.accept = true;
    ok.sink.emit('drain');
    await vi.advanceTimersByTimeAsync(SSE_HEARTBEAT_MS * 3);
    expect(ok.stream.closedBy).toBeUndefined();
  });

  it('back-pressure: antrean tulis > 1 MB → diputus; tahanan catch-up melewati batas → ditutup', () => {
    const big = open();
    big.stream.goLive(0);
    big.sink.accept = false;
    big.sink.writableLength = DEFAULT_SSE_OPTIONS.maxQueueBytes;
    big.stream.push(msg(1));
    expect(big.stream.closedBy).toBe('backpressure');

    const held = open();
    for (let s = 1; s <= DEFAULT_SSE_OPTIONS.maxBuffered + 1; s++) held.stream.push(msg(s));
    expect(held.stream.closedBy).toBe('backpressure');
  });
});

describe('closeOnDisconnect (review #32)', () => {
  it('socket sudah putus sebelum listener terpasang → stream langsung ditutup; putus belakangan → lewat event close', () => {
    const gone = open();
    const onClose = vi.fn();
    const dead = Object.assign(new EventEmitter(), { destroyed: true });
    closeOnDisconnect(dead, { close: onClose });
    expect(onClose).toHaveBeenCalledWith('client');
    // stream asli: ditutup sebelum start() → start() tidak memasang heartbeat/kedaluwarsa
    const early = open({ expiresInMs: 60_000 });
    closeOnDisconnect(Object.assign(new EventEmitter(), { destroyed: true }), early.stream);
    early.stream.start();
    expect(early.stream.closedBy).toBe('client');
    expect(vi.getTimerCount()).toBe(0);

    const live = Object.assign(new EventEmitter(), { destroyed: false });
    closeOnDisconnect(live, gone.stream);
    expect(gone.stream.closedBy).toBeUndefined();
    live.emit('close');
    expect(gone.stream.closedBy).toBe('client');
  });
});

describe('SseHub (PLATFORM-008)', () => {
  const limits = { perOutlet: 20, perProcess: 500 };
  const join = (hub: SseHub, o: Parameters<typeof open>[0] = {}) => {
    const s = open({
      ...o,
      onClose: (x) => {
        hub.remove(x);
      },
    });
    s.stream.goLive(0);
    return { ...s, admitted: hub.admit(s.stream, limits) };
  };
  const row = (seq: bigint, tenantId: string, outletId: string | null, type = 'OrderPaid') => ({
    seq,
    tenantId,
    outletId,
    type,
    version: 1,
    occurredAt: new Date('2026-12-02T01:05:00Z'),
    payload: { orderId: ORDER, grandTotal: 35200 },
  });

  it('routing: tenant + outlet token saja; event level tenant ke semua outlet tenant; tanpa payload', () => {
    const hub = new SseHub();
    const snp = join(hub);
    const kmg = join(hub, { outletId: O.KMG, deviceId: 'K9' });
    hub.publish([
      row(1n, T.A, O.SNP),
      row(2n, T.A, O.KMG),
      row(3n, T.B, O.SNP), // tenant B, ID outlet sama: tetap tidak bocor
      row(4n, T.A, null),
      row(5n, T.A, O.SNP, 'TenantProvisioned'), // tanpa proyeksi sse
    ]);
    expect(snp.sink.seqs()).toEqual([1, 4]);
    expect(kmg.sink.seqs()).toEqual([2, 4]);
    expect(snp.sink.chunks.join('')).not.toContain('grandTotal');
    expect(toSseMessage(row(1n, T.A, O.SNP))?.ref).toEqual({ orderId: ORDER });
  });

  it('batas: stream ke-3 satu perangkat menutup yang tertua; batas outlet/proses → ditolak, lama tetap', () => {
    const hub = new SseHub();
    const [a, b] = [join(hub), join(hub)];
    const c = join(hub);
    expect(MAX_STREAMS_PER_DEVICE).toBe(2);
    expect([a.admitted, b.admitted, c.admitted]).toEqual([true, true, true]);
    expect(a.stream.closedBy).toBe('evicted');
    expect(b.stream.closedBy).toBeUndefined();
    expect(hub.size).toBe(2);

    const small = { perOutlet: 3, perProcess: 500 };
    const d = open({
      deviceId: 'K2',
      onClose: (x) => {
        hub.remove(x);
      },
    });
    expect(hub.admit(d.stream, small)).toBe(true);
    const e = open({ deviceId: 'K3' });
    expect(hub.admit(e.stream, small)).toBe(false);
    expect(hub.admit(e.stream, { perOutlet: 20, perProcess: 3 })).toBe(false);
    expect([b, c, d].map((x) => x.stream.closedBy)).toEqual([undefined, undefined, undefined]);
    // perangkat penuh + outlet penuh: stream baru menggantikan yang tertua milik perangkat itu
    const f = open({
      deviceId: 'K1',
      onClose: (x) => {
        hub.remove(x);
      },
    });
    expect(hub.admit(f.stream, small)).toBe(true);
    expect(b.stream.closedBy).toBe('evicted');

    hub.onModuleDestroy();
    expect(hub.size).toBe(0);
    expect(c.sink.ended).toBe(true);
  });
});
