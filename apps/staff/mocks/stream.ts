// Stream SSE tiruan PLATFORM-008 (dev & smoke): hello → catch-up `seq > since` → event baru + heartbeat `: hb`.
import {
  SSE_CONTROL,
  SSE_HEARTBEAT_MS,
  StreamQuerySchema,
  type SseMessage,
} from '@seduhin/contracts';
import { E1_IDS as I } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';

import { fail, onMockEvent, onReset, outletOf, sessionFrom } from './handlers';

interface Sub {
  outletId: string;
  send: (t: string) => void;
  end: (closeBody: boolean) => void;
}
const state = { log: [] as SseMessage[], subs: new Set<Sub>(), downUntil: 0 };

const frame = (event: string, data: unknown, id?: number) =>
  `${id === undefined ? '' : `id: ${String(id)}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** "Server mati": putus semua stream; sambungan baru gagal (galat jaringan) selama `downMs`. */
export function dropMockStreams(downMs = 0) {
  state.downUntil = Date.now() + downMs;
  for (const s of [...state.subs]) s.end(true);
}
onReset(() => {
  dropMockStreams();
  state.log = [];
});
// `seq` global seperti relay outbox: per outlet boleh bolong.
onMockEvent((outletId, type, ref) => {
  const seq = state.log.length + 1;
  const m = { seq, type, v: 1, outletId, occurredAt: new Date().toISOString(), ref };
  state.log.push(m);
  for (const s of state.subs) if (s.outletId === outletId) s.send(frame(type, m, m.seq));
});

export const streamHandlers = [
  http.get('/api/outlets/:outletId/stream', ({ request, params }) => {
    if (Date.now() < state.downUntil) return HttpResponse.error();
    const s = sessionFrom(request);
    if (s instanceof Response) return s;
    const outletId = I.outlet[outletOf(s.device)];
    if (params.outletId !== outletId) return fail('NOT_FOUND');
    const q = StreamQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!q.success) return fail('VALIDATION', { issues: [] });
    const mine = state.log.filter((m) => m.outletId === outletId);
    const headSeq = mine.at(-1)?.seq ?? 0;
    const since = q.data.since ?? headSeq;
    const enc = new TextEncoder();
    let sub: Sub | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        const send = (t: string) => {
          ctrl.enqueue(enc.encode(t));
        };
        const hb = setInterval(() => {
          send(': hb\n\n');
        }, SSE_HEARTBEAT_MS);
        const end = (closeBody: boolean) => {
          clearInterval(hb);
          if (state.subs.delete(me) && closeBody) ctrl.close();
        };
        const me: Sub = { outletId, send, end };
        state.subs.add((sub = me));
        send(frame(SSE_CONTROL.hello, { headSeq }));
        if (since > headSeq) {
          send(frame(SSE_CONTROL.reset, { headSeq }));
          end(true);
        } else for (const m of mine) if (m.seq > since) send(frame(m.type, m, m.seq));
      },
      cancel: () => sub?.end(false),
    });
    return new HttpResponse(body, {
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }),
];
