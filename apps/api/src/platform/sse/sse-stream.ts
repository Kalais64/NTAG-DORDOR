import { SSE_HEARTBEAT_MS } from '@seduhin/contracts';
import type { SseHello, SseMessage, SSE_CONTROL } from '@seduhin/contracts';

/** Bagian `ServerResponse` yang dipakai stream (test memakai tiruan). */
export interface SseSink {
  write(chunk: string): boolean;
  end(): void;
  destroy(): void;
  readonly writableLength: number;
  once(event: 'drain', cb: () => void): unknown;
}

export interface SseOptions {
  /** Heartbeat `: hb` + cek ulang perangkat/staf. */
  readonly heartbeatMs: number;
  /** Antrean tulis socket melewati batas ini → stream ditutup (klien menyambung lagi dengan `since`). */
  readonly maxQueueBytes: number;
  /** Event live yang ditahan selama catch-up; melewati batas → stream ditutup. */
  readonly maxBuffered: number;
}

/** Aturan sistem PLATFORM-008 (bukan setelan). */
export const DEFAULT_SSE_OPTIONS: SseOptions = {
  heartbeatMs: SSE_HEARTBEAT_MS,
  maxQueueBytes: 1024 * 1024,
  maxBuffered: 1000,
};
/** `drain` tidak datang dalam sekian heartbeat → stream ditutup. */
const DRAIN_TICKS = 2;
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface SseStreamIdentity {
  readonly tenantId: string;
  readonly outletId: string;
  readonly deviceId: string;
}

export interface SseStreamHooks {
  /** Status perangkat/staf masih sah? Dipanggil tiap heartbeat; `false`/galat → tutup. */
  revalidate(): Promise<boolean>;
  /** Dipanggil sekali saat stream ditutup (sebab apa pun): lepas dari hub. */
  onClose(stream: SseStream): void;
  /** Sisa umur access token (ms); stream `Bearer` ditutup saat `exp`. Kosong = token perangkat. */
  readonly expiresInMs?: number;
}

/**
 * Tutup stream saat koneksi putus. Socket bisa sudah putus sebelum listener terpasang (klien pergi selama `await`
 * pembacaan setelan/limit): event `close` tidak akan datang lagi, jadi status `destroyed` dicek langsung.
 */
export function closeOnDisconnect(
  res: { readonly destroyed: boolean; on(event: 'close', cb: () => void): unknown },
  stream: Pick<SseStream, 'close'>,
): void {
  res.on('close', () => {
    stream.close('client');
  });
  if (res.destroyed) stream.close('client');
}

export type SseCloseReason = 'client' | 'revoked' | 'expired' | 'backpressure' | 'evicted' | 'done';

/**
 * Satu koneksi SSE. Selama catch-up event live DITAHAN (`buffering`); `goLive` mengirim tahanan dengan `seq` > yang
 * terakhir terkirim, jadi urutan tanpa celah dan tanpa duplikat (dedup per `seq`).
 */
export class SseStream {
  private buffering = true;
  private buffer: SseMessage[] = [];
  private lastSent = -1;
  private waitingDrainTicks: number | undefined;
  private checking = false;
  private timers: NodeJS.Timeout[] = [];
  closedBy: SseCloseReason | undefined;

  constructor(
    readonly id: SseStreamIdentity,
    private readonly sink: SseSink,
    private readonly opts: SseOptions,
    private readonly hooks: SseStreamHooks,
  ) {}

  start(): void {
    if (this.closedBy) return; // sudah ditutup (socket putus sebelum start): jangan pasang timer yang tak dibersihkan
    this.timers.push(
      setInterval(() => {
        this.tick();
      }, this.opts.heartbeatMs),
    );
    const exp = this.hooks.expiresInMs;
    if (exp !== undefined)
      this.timers.push(
        setTimeout(
          () => {
            this.close('expired');
          },
          Math.min(Math.max(exp, 0), MAX_TIMER_MS),
        ),
      );
  }

  control(event: (typeof SSE_CONTROL)[keyof typeof SSE_CONTROL], data: SseHello): void {
    this.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  /** Kirim langsung (catch-up / live); `seq` ≤ yang terakhir terkirim diabaikan. */
  send(msg: SseMessage): void {
    if (msg.seq <= this.lastSent) return;
    this.lastSent = msg.seq;
    this.write(`id: ${String(msg.seq)}\nevent: ${msg.type}\ndata: ${JSON.stringify(msg)}\n\n`);
  }

  /** Dari hub (setelah commit relay). */
  push(msg: SseMessage): void {
    if (this.closedBy) return;
    if (!this.buffering) {
      this.send(msg);
      return;
    }
    this.buffer.push(msg);
    if (this.buffer.length > this.opts.maxBuffered) this.close('backpressure');
  }

  /** Catch-up selesai: `cursor` = `since` / `headSeq` / `seq` terakhir catch-up; kirim tahanan sesudahnya. */
  goLive(cursor: number): void {
    this.lastSent = Math.max(this.lastSent, cursor);
    const held = this.buffer.sort((a, b) => a.seq - b.seq);
    this.buffer = [];
    this.buffering = false;
    for (const m of held) this.send(m);
  }

  /** Idempoten. `backpressure` memutus socket; selain itu mengakhiri respons dengan rapi. */
  close(reason: SseCloseReason): void {
    if (this.closedBy) return;
    this.closedBy = reason;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.buffer = [];
    if (reason === 'backpressure') this.sink.destroy();
    else this.sink.end();
    this.hooks.onClose(this);
  }

  private write(chunk: string): void {
    if (this.closedBy) return;
    const ok = this.sink.write(chunk);
    if (this.sink.writableLength > this.opts.maxQueueBytes) {
      this.close('backpressure');
      return;
    }
    if (!ok && this.waitingDrainTicks === undefined) {
      this.waitingDrainTicks = 0;
      this.sink.once('drain', () => {
        this.waitingDrainTicks = undefined;
      });
    }
  }

  private tick(): void {
    if (this.waitingDrainTicks !== undefined) {
      this.waitingDrainTicks += 1;
      if (this.waitingDrainTicks >= DRAIN_TICKS) this.close('backpressure');
    } else {
      this.write(': hb\n\n');
    }
    if (this.closedBy || this.checking) return;
    this.checking = true;
    this.hooks
      .revalidate()
      .then(
        (ok) => {
          if (!ok) this.close('revoked');
        },
        () => {
          this.close('revoked');
        },
      )
      .finally(() => {
        this.checking = false;
      });
  }
}
