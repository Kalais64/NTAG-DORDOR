// Klien SSE uji (PLATFORM-008): `fetch` + ReadableStream, sama seperti klien `apps/staff` (EventSource tidak bisa
// mengirim header Authorization). Frame dipisah `\n\n`; komentar (`: hb`) disimpan sebagai `{ comment }`.

export interface Frame {
  id?: string;
  event?: string;
  data?: unknown;
  comment?: string;
}

export interface SseClient {
  status: number;
  headers: Headers;
  frames: Frame[];
  /** Selesai saat server menutup stream. */
  ended: Promise<void>;
  /** Frame berikutnya (setelah frame yang sudah dikembalikan `next`) yang memenuhi `pred`. */
  next(pred: (f: Frame) => boolean, ms?: number): Promise<Frame>;
  close(): void;
}

function parse(block: string): Frame {
  const f: Frame = {};
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) f.comment = line.slice(1).trim();
    else if (line.startsWith('id: ')) f.id = line.slice(4);
    else if (line.startsWith('event: ')) f.event = line.slice(7);
    else if (line.startsWith('data: ')) f.data = JSON.parse(line.slice(6)) as unknown;
  }
  return f;
}

export async function openStream(url: string, headers: Record<string, string>): Promise<SseClient> {
  const ac = new AbortController();
  const res = await fetch(url, { headers, signal: ac.signal });
  const frames: Frame[] = [];
  const waiters = new Set<() => void>();
  const notify = () => {
    for (const w of [...waiters]) w();
  };
  let done = false;
  let cursor = 0;
  const ended = (async () => {
    if (!res.body) return;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    try {
      for (;;) {
        const { value, done: eof } = await reader.read();
        if (eof) break;
        buf += value;
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          frames.push(parse(buf.slice(0, i)));
          buf = buf.slice(i + 2);
        }
        notify();
      }
    } catch {
      // abort klien / socket diputus server
    } finally {
      done = true;
      notify();
    }
  })();
  return {
    status: res.status,
    headers: res.headers,
    frames,
    ended,
    close: () => {
      ac.abort();
    },
    next(pred, ms = 5000) {
      return new Promise<Frame>((resolve, reject) => {
        const check = () => {
          for (; cursor < frames.length; cursor++) {
            const f = frames[cursor];
            if (f && pred(f)) {
              cursor += 1;
              waiters.delete(check);
              clearTimeout(timer);
              resolve(f);
              return;
            }
          }
          if (done) {
            waiters.delete(check);
            clearTimeout(timer);
            reject(new Error('stream berakhir'));
          }
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`timeout menunggu frame; diterima: ${JSON.stringify(frames)}`));
        }, ms);
        waiters.add(check);
        check();
      });
    },
  };
}

export const isEvent = (f: Frame) => f.id !== undefined;
