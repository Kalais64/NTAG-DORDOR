import {
  API_PREFIX,
  AUTH_SCHEME,
  SSE_CONTROL,
  SSE_HEARTBEAT_MS,
  SseHelloSchema,
  SseMessageSchema,
  streamPath,
  type SseMessage,
} from '@seduhin/contracts';

import { apiBaseUrl, refreshAccess } from '../api';
import { session } from '../session';
import { createSseParser, type SseFrame } from './sse-parser';

/** Tanpa byte (termasuk `: hb`, juga menunggu header respons) selama ini → koneksi dianggap mati. */
export const HEARTBEAT_TIMEOUT_MS = 2 * SSE_HEARTBEAT_MS;

/** Backoff eksponensial 1→30 dtk dengan jitter (separuh tetap + separuh acak) agar tablet tidak menyerbu bersamaan. */
export function backoffDelay(attempt: number, random = Math.random) {
  const cap = Math.min(30_000, 1_000 * 2 ** attempt);
  return cap / 2 + (random() * cap) / 2;
}

/** `Retry-After` (detik) dari 503 `STREAM_LIMIT`; dibatasi 5 mnt; tidak sah → `fallbackMs`. */
export function retryAfterMs(header: string | null, fallbackMs: number) {
  return Number(header) > 0 ? Math.min(Number(header), 300) * 1000 : fallbackMs;
}

/** `seq` terakhir yang diterima per outlet (memori), dipakai sebagai `?since=` termasuk lintas sesi PIN. */
const cursors = new Map<string, number>();
export const forgetCursors = () => {
  cursors.clear();
};

export interface OutletStreamOptions {
  outletId: string;
  /** Event domain tipis (lolos `SseMessageSchema`; tipe lain dilewati, `seq` tetap maju). */
  onEvent: (m: SseMessage) => void;
  /** `reset` dari server, atau sambungan pertama tanpa kursor: muat ulang data penuh. */
  onReset: () => void;
  onStatus?: (open: boolean) => void;
  random?: () => number;
}

/**
 * Stream SSE outlet sesi PIN (PLATFORM-008): `fetch` + `ReadableStream` (EventSource tidak bisa mengirim `Authorization`).
 * Berhenti sendiri saat sesi berakhir/berganti; offline → menunggu `online`; tab kembali terlihat (iPad menangguhkan
 * tab latar) → sambung ulang segera bila koneksi diam.
 */
export function openOutletStream(o: OutletStreamOptions) {
  const sid = session.id();
  let attempt = 0;
  let stopped = false;
  let refreshed = false;
  let forceNow = false;
  let ctrl: AbortController | null = null;
  let wake: (() => void) | null = null;
  let lastByteAt = 0;
  const backoff = () => backoffDelay(attempt++, o.random);
  const status = (open: boolean) => {
    if (!stopped) o.onStatus?.(open);
  };
  const pause = (ms: number | null) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        window.removeEventListener('online', done);
        wake = null;
        resolve();
      };
      const timer = ms === null ? undefined : setTimeout(done, ms);
      window.addEventListener('online', done);
      wake = done;
    });

  async function connect(token: string): Promise<'stop' | 'now' | number> {
    const c = (ctrl = new AbortController());
    // Hanya 401 tepat pada percobaan sesudah refresh yang berarti staf dicabut; 503/jaringan di antaranya
    // (lalu token kedaluwarsa saat tablet diam) harus memicu refresh baru, bukan logout.
    const afterRefresh = refreshed;
    refreshed = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      lastByteAt = Date.now();
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        c.abort();
      }, HEARTBEAT_TIMEOUT_MS);
    };
    let reset = false as boolean; // diubah di `onFrame` (TS tidak melihatnya)
    const onFrame = (f: SseFrame) => {
      if (f.event === SSE_CONTROL.hello || f.event === SSE_CONTROL.reset) {
        const { headSeq } = SseHelloSchema.parse(JSON.parse(f.data));
        reset = f.event === SSE_CONTROL.reset;
        if (!reset) attempt = 0;
        status(!reset);
        if (!reset && cursors.has(o.outletId)) return;
        cursors.set(o.outletId, headSeq);
        o.onReset();
        return;
      }
      const seq = Number(f.id);
      if (Number.isSafeInteger(seq) && seq > (cursors.get(o.outletId) ?? -1))
        cursors.set(o.outletId, seq);
      const msg = SseMessageSchema.safeParse(JSON.parse(f.data));
      if (msg.success) o.onEvent(msg.data);
    };
    try {
      arm();
      const since = cursors.get(o.outletId);
      const res = await fetch(
        `${apiBaseUrl()}${API_PREFIX}${streamPath(o.outletId)}${since === undefined ? '' : `?since=${String(since)}`}`,
        {
          headers: { Authorization: `${AUTH_SCHEME.bearer} ${token}`, Accept: 'text/event-stream' },
          cache: 'no-store',
          signal: c.signal,
        },
      );
      if (res.status === 401 && !stopped) {
        // 401 lagi tepat setelah refresh = staf dinonaktifkan/dicabut → sesi berakhir (sama dengan `api()`).
        if (afterRefresh) session.clear('rejected', sid);
        const next = afterRefresh ? null : await refreshAccess(sid, token).catch(() => undefined);
        refreshed = typeof next === 'string';
        return next === null ? 'stop' : next === undefined ? backoff() : 'now';
      }
      if (res.status === 503) return retryAfterMs(res.headers.get('Retry-After'), backoff());
      if (!res.ok || !res.body) return backoff();
      const push = createSseParser(onFrame);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        arm();
        push(decoder.decode(value, { stream: true }));
      }
    } catch {
      // Diputus: heartbeat habis, offline, stop(), jaringan, atau `data` bukan JSON (sambung ulang dari `since`).
    } finally {
      clearTimeout(watchdog);
      c.abort();
      ctrl = null;
    }
    if (stopped) return 'stop';
    return reset || forceNow ? 'now' : backoff();
  }

  async function run() {
    status(false);
    while (!stopped && session.get() && session.id() === sid) {
      if (!navigator.onLine) await pause(null);
      else {
        forceNow = false;
        const next = await connect(session.get()?.accessToken ?? '');
        status(false);
        if (next === 'stop') break;
        if (next !== 'now') await pause(next);
      }
    }
    stop(); // lepas listener juga saat berhenti sendiri (refresh ditolak, sesi berganti)
  }

  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    if (wake) wake();
    else if (ctrl && Date.now() - lastByteAt > SSE_HEARTBEAT_MS) {
      forceNow = true;
      ctrl.abort();
    }
  };
  const onOffline = () => ctrl?.abort();
  const stop = () => {
    stopped = true;
    unsubscribe();
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('offline', onOffline);
    ctrl?.abort();
    wake?.();
  };
  const unsubscribe = session.subscribe(() => {
    if (!session.get() || session.id() !== sid) stop();
  });
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('offline', onOffline);
  void run();
  return { stop };
}
