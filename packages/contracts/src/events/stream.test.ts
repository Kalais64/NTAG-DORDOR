import { describe, expect, it } from 'vitest';

import { ERROR_STATUS } from '../common/http.js';
import { EVENT_REGISTRY } from './registry.js';
import { SseMessageSchema, StreamQuerySchema, streamPath } from './stream.js';

const id = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const other = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';

describe('stream SSE (PLATFORM-008)', () => {
  it('proyeksi sse: hanya ID dari payload, event tanpa proyeksi tidak dikirim', () => {
    const ref = (key: string, payload: unknown) => EVENT_REGISTRY.get(key)?.sse?.(payload);
    expect(ref('OrderPaid@1', { orderId: id, outletId: other, grandTotal: 35200 })).toEqual({
      orderId: id,
    });
    expect(ref('OrderSubmitted@1', { orderId: id, lines: [] })).toEqual({ orderId: id });
    expect(ref('ShiftOpened@1', { shiftId: id, openingFloat: 0 })).toEqual({ shiftId: id });
    expect(EVENT_REGISTRY.get('TenantProvisioned@1')?.sse).toBeUndefined();
    expect(() => ref('OrderPaid@1', { orderId: 'bukan-uuid' })).toThrow();
  });

  it('query: since bilangan bulat ≥ 0 atau kosong; token / kunci lain ditolak', () => {
    expect(StreamQuerySchema.parse({})).toEqual({});
    expect(StreamQuerySchema.parse({ since: '0' })).toEqual({ since: 0 });
    expect(StreamQuerySchema.parse({ since: '42' })).toEqual({ since: 42 });
    for (const since of ['', '-1', '01', '1.5', 'abc', '99999999999999999'])
      expect(StreamQuerySchema.safeParse({ since }).success).toBe(false);
    expect(StreamQuerySchema.safeParse({ token: 'x' }).success).toBe(false);
    expect(StreamQuerySchema.safeParse({ since: '1', access_token: 'x' }).success).toBe(false);
  });

  it('pesan tipis: tanpa payload; outletId null = level tenant; 503 STREAM_LIMIT', () => {
    const msg = {
      seq: 7,
      type: 'OrderPaid',
      v: 1,
      outletId: null,
      occurredAt: '2026-12-02T01:05:00.000Z',
      ref: { orderId: id },
    };
    expect(SseMessageSchema.parse(msg)).toEqual(msg);
    expect(SseMessageSchema.safeParse({ ...msg, payload: {} }).success).toBe(false);
    expect(streamPath(id)).toBe(`/outlets/${id}/stream`);
    expect(ERROR_STATUS.STREAM_LIMIT).toBe(503);
  });
});
