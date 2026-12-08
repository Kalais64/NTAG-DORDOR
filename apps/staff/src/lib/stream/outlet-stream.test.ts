// @vitest-environment jsdom
import { SSE_HEARTBEAT_MS, type SseMessage } from '@seduhin/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { session, type Session } from '../session';
import {
  backoffDelay,
  forgetCursors,
  HEARTBEAT_TIMEOUT_MS,
  openOutletStream,
  retryAfterMs,
} from './outlet-stream';

const refreshAccess = vi.hoisted(() =>
  vi.fn<(sid: number, stale: string) => Promise<string | null>>(),
);
vi.mock('../api', () => ({ apiBaseUrl: () => 'http://api.test', refreshAccess }));

const OUTLET = '0190a000-0000-7000-8000-000000a10000';
const SHIFT = '0190a000-0000-7000-8000-0000000000f1';
const enc = new TextEncoder();

/** Balasan `fetch` berikutnya (antrean); default stream 200 yang dikendalikan test. */
type Reply = 'stream' | 'network' | { status: number; retryAfter?: string };
interface Conn {
  url: string;
  auth: string | null;
  aborted: () => boolean;
  send: (text: string) => void;
  end: () => void;
}
let replies: Reply[];
let conns: Conn[];

function fakeFetch(url: string, init: RequestInit) {
  const reply = replies.shift() ?? 'stream';
  if (reply === 'network') return Promise.reject(new TypeError('Failed to fetch'));
  if (reply !== 'stream') {
    const headers = reply.retryAfter ? { 'Retry-After': reply.retryAfter } : undefined;
    return Promise.resolve(new Response(null, { status: reply.status, headers }));
  }
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) });
  const signal = init.signal ?? new AbortController().signal;
  signal.addEventListener('abort', () => {
    if (!closed) ctrl.error(new DOMException('aborted', 'AbortError'));
    closed = true;
  });
  conns.push({
    url,
    auth: new Headers(init.headers).get('Authorization'),
    aborted: () => signal.aborted,
    send: (t) => {
      ctrl.enqueue(enc.encode(t));
    },
    end: () => {
      closed = true;
      ctrl.close();
    },
  });
  return Promise.resolve(new Response(body, { status: 200 }));
}

const hello = (headSeq: number, event = 'hello') =>
  `event: ${event}\ndata: ${JSON.stringify({ headSeq })}\n\n`;
const shiftOpened = (seq: number) =>
  `id: ${String(seq)}\nevent: ShiftOpened\ndata: ${JSON.stringify({
    seq,
    type: 'ShiftOpened',
    v: 1,
    outletId: OUTLET,
    occurredAt: '2026-12-08T03:00:00.000Z',
    ref: { shiftId: SHIFT },
  })}\n\n`;

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const since = (c: Conn | undefined) => (c ? new URL(c.url).searchParams.get('since') : undefined);
const last = () => conns.at(-1);

function login(token = 'tok1') {
  session.set({ accessToken: token, expiresAt: Date.now() + 900_000, user: {} as Session['user'] });
  return session.id();
}

function open() {
  const events: SseMessage[] = [];
  const resets = vi.fn();
  const status: boolean[] = [];
  const stream = openOutletStream({
    outletId: OUTLET,
    onEvent: (m) => events.push(m),
    onReset: resets,
    onStatus: (s) => status.push(s),
    random: () => 0, // backoff = separuh batas: 500, 1.000, 2.000, ...
  });
  return { stream, events, resets, status };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  replies = [];
  conns = [];
  forgetCursors();
  refreshAccess.mockReset();
  login();
});
afterEach(() => {
  session.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('backoff & Retry-After [PLATFORM-008]', () => {
  it('eksponensial 1→30 dtk dengan jitter separuh acak', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 10].map((a) => backoffDelay(a, () => 0))).toEqual([
      500, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000,
    ]);
    expect(backoffDelay(10, () => 1)).toBe(30_000);
    expect(backoffDelay(2, () => 0.5)).toBe(3_000);
  });
  it('Retry-After detik → ms, dibatasi 5 mnt; tidak sah → fallback', () => {
    expect(retryAfterMs('30', 1)).toBe(30_000);
    expect(retryAfterMs('9999', 1)).toBe(300_000);
    for (const h of [null, '', 'abc', '-5', '0']) expect(retryAfterMs(h, 7)).toBe(7);
  });
});

describe('stream SSE outlet [PLATFORM-008]', () => {
  it('Bearer di header; hello pertama → muat ulang penuh; event → onEvent; sambung ulang membawa ?since= seq terakhir', async () => {
    const s = open();
    await tick();
    expect(conns).toHaveLength(1);
    expect(conns[0]?.url).toBe(`http://api.test/api/outlets/${OUTLET}/stream`);
    expect(conns[0]?.auth).toBe('Bearer tok1');

    conns[0]?.send(hello(5));
    await tick();
    expect(s.resets).toHaveBeenCalledTimes(1);
    expect(s.status.at(-1)).toBe(true);
    conns[0]?.send(shiftOpened(7) + 'id: 8\nevent: TipeBaru\ndata: {"tidak":"dikenal"}\n\n');
    await tick();
    expect(s.events.map((e) => [e.type, e.ref])).toEqual([['ShiftOpened', { shiftId: SHIFT }]]);

    conns[0]?.end();
    await tick(499);
    expect(conns).toHaveLength(1);
    await tick(1);
    expect(since(conns[1])).toBe('8');
    conns[1]?.send(hello(9));
    await tick();
    expect(s.resets).toHaveBeenCalledTimes(1);
    s.stream.stop();
  });

  it('gagal berturut-turut → backoff naik eksponensial; hello mengembalikan ke awal', async () => {
    replies = ['network', 'network', { status: 502 }];
    const s = open();
    await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
    for (const [wait, calls] of [
      [500, 2],
      [1_000, 3],
      [2_000, 4],
    ] as const) {
      await tick(wait - 1);
      expect(fetch).toHaveBeenCalledTimes(calls - 1);
      await tick(1);
      expect(fetch).toHaveBeenCalledTimes(calls);
    }
    expect(s.status.every((x) => !x)).toBe(true);
    last()?.send(hello(0));
    await tick();
    last()?.end();
    await tick(500);
    expect(fetch).toHaveBeenCalledTimes(5);
    s.stream.stop();
  });

  it('503 STREAM_LIMIT → menunggu Retry-After, bukan backoff', async () => {
    replies = [{ status: 503, retryAfter: '30' }];
    const s = open();
    await tick(29_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    s.stream.stop();
  });

  it('reset → muat ulang penuh lalu sambung segera dengan since = headSeq dari reset', async () => {
    const s = open();
    await tick();
    conns[0]?.send(hello(2) + shiftOpened(4));
    await tick();
    conns[0]?.end();
    await tick(500);
    conns[1]?.send(hello(1) + hello(1, 'reset'));
    conns[1]?.end();
    await tick();
    expect(s.resets).toHaveBeenCalledTimes(2);
    expect(conns).toHaveLength(3);
    expect(since(conns[2])).toBe('1');
    s.stream.stop();
  });

  it('tanpa byte 2× heartbeat → diputus dan disambung ulang; `: hb` menjaga koneksi', async () => {
    const s = open();
    await tick();
    conns[0]?.send(hello(3));
    await tick(SSE_HEARTBEAT_MS);
    conns[0]?.send(': hb\n\n');
    await tick(HEARTBEAT_TIMEOUT_MS - 1);
    expect(conns[0]?.aborted()).toBe(false);
    await tick(1);
    expect(conns[0]?.aborted()).toBe(true);
    expect(s.status.at(-1)).toBe(false);
    await tick(500);
    expect(conns).toHaveLength(2);
    expect(since(conns[1])).toBe('3');
    s.stream.stop();
  });

  it('header respons tidak datang → batas waktu yang sama berlaku', async () => {
    vi.mocked(fetch).mockImplementationOnce(
      (_u, init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const s = open();
    await tick(HEARTBEAT_TIMEOUT_MS + 500);
    expect(fetch).toHaveBeenCalledTimes(2);
    s.stream.stop();
  });

  it('401 → refresh single-flight (sid + token basi) lalu sambung segera dengan token baru', async () => {
    const sid = session.id();
    refreshAccess.mockImplementation((forSid) => {
      session.renew(forSid, 'tok2', Date.now() + 900_000);
      return Promise.resolve('tok2');
    });
    replies = [{ status: 401 }];
    const s = open();
    await tick();
    expect(refreshAccess).toHaveBeenCalledWith(sid, 'tok1');
    expect(conns).toHaveLength(1);
    expect(conns[0]?.auth).toBe('Bearer tok2');
    expect(session.id()).toBe(sid);
    s.stream.stop();
  });

  it('refresh ditolak → berhenti; 401 lagi setelah refresh → sesi berakhir (rejected) dan berhenti', async () => {
    refreshAccess.mockResolvedValueOnce(null);
    replies = [{ status: 401 }];
    open();
    await tick(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);

    login();
    refreshAccess.mockResolvedValueOnce('tok1');
    replies = [{ status: 401 }, { status: 401 }];
    open();
    await tick(60_000);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(session.get()).toBeNull();
    expect(session.ended()).toBe('rejected');
  });

  it('refresh berhasil lalu 503/jaringan, kemudian 401 (token kedaluwarsa) → refresh lagi, bukan logout', async () => {
    refreshAccess.mockResolvedValueOnce('tok1').mockResolvedValueOnce('tok1');
    replies = [{ status: 401 }, { status: 503 }, 'network', { status: 401 }];
    const s = open();
    await tick(60_000);
    expect(refreshAccess).toHaveBeenCalledTimes(2);
    expect(session.get()).not.toBeNull();
    expect(session.ended()).toBeNull();
    s.stream.stop();
  });

  it('refresh gagal jaringan → backoff, sesi tetap', async () => {
    refreshAccess.mockRejectedValueOnce(new Error('offline'));
    replies = [{ status: 401 }];
    const s = open();
    await tick(500);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(session.get()).not.toBeNull();
    s.stream.stop();
  });

  it('offline → stream diputus dan tidak ada sambungan sampai online; lanjut dengan since', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get');
    const s = open();
    await tick();
    conns[0]?.send(hello(0) + shiftOpened(6));
    await tick();
    onLine.mockReturnValue(false);
    window.dispatchEvent(new Event('offline'));
    await tick();
    expect(conns[0]?.aborted()).toBe(true);
    await tick(120_000);
    expect(conns).toHaveLength(1);
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await tick();
    expect(conns).toHaveLength(2);
    expect(since(conns[1])).toBe('6');
    s.stream.stop();
  });

  it('sesi berakhir atau berganti → stream berhenti sendiri', async () => {
    open();
    await tick();
    session.clear();
    await tick(60_000);
    expect(conns[0]?.aborted()).toBe(true);
    expect(conns).toHaveLength(1);

    login();
    open();
    await tick();
    login('tok-bima');
    await tick(60_000);
    expect(conns[1]?.aborted()).toBe(true);
    expect(conns).toHaveLength(2);
  });

  it('tab kembali terlihat setelah diam > heartbeat → sambung ulang segera', async () => {
    const s = open();
    await tick();
    conns[0]?.send(hello(1));
    await tick(SSE_HEARTBEAT_MS + 1);
    document.dispatchEvent(new Event('visibilitychange'));
    await tick();
    expect(conns).toHaveLength(2);
    expect(since(conns[1])).toBe('1');
    s.stream.stop();
  });
});
