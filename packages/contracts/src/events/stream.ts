import { z } from 'zod';

import { TimestampSchema } from '../common/http.js';

/**
 * Stream realtime outlet (PLATFORM-008): `GET /outlets/:outletId/stream?since=<seq>`, `text/event-stream`.
 * Klien memakai `fetch` + `ReadableStream` (EventSource tidak bisa mengirim header `Authorization`).
 * Pesan: `event: hello` dulu, lalu event domain (`id: <seq>`, `event: <type>`), heartbeat komentar `: hb`.
 */
export const streamPath = (outletId: string): string => `/outlets/${outletId}/stream`;

/** Heartbeat komentar `: hb` (jauh di bawah Proxy Read Timeout Cloudflare 125 dtk). */
export const SSE_HEARTBEAT_MS = 25_000;
/** Nama event kontrol (bukan event domain). */
export const SSE_CONTROL = { hello: 'hello', reset: 'reset' } as const;

/** Kursor `seq` (bilangan bulat ≥ 0, aman untuk `number`). */
const SeqSchema = z.int().min(0);

/**
 * Query stream. Token HANYA lewat header: query lain (mis. `token`) → 400 `VALIDATION`.
 * `since` kosong = mulai dari `headSeq` (tanpa catch-up).
 */
export const StreamQuerySchema = z.strictObject({
  since: z
    .string()
    .regex(/^(0|[1-9][0-9]*)$/)
    .max(16)
    .transform(Number)
    .pipe(SeqSchema)
    .optional(),
});

/** ID entitas dari proyeksi `sse` registry, mis. `{ orderId }`. Klien mengambil data lewat REST. */
export const SseRefSchema = z.record(z.string(), z.uuid());
export type SseRef = z.output<typeof SseRefSchema>;

/** Event tipis (`data` event domain). `outletId` null = event level tenant (dikirim ke semua outlet tenant). */
export const SseMessageSchema = z.strictObject({
  seq: SeqSchema,
  type: z.string().min(1),
  v: z.int().positive(),
  outletId: z.uuid().nullable(),
  occurredAt: TimestampSchema,
  ref: SseRefSchema,
});
export type SseMessage = z.output<typeof SseMessageSchema>;

/**
 * `hello` (pesan pertama) dan `reset` (lalu server menutup stream). `headSeq` = `seq` terbesar yang terlihat untuk
 * outlet ini. Setelah `reset`, klien memuat ulang data penuh lalu menyambung dengan `since = headSeq`.
 * `seq` boleh bolong: klien hanya memakai `seq` terakhir yang diterima sebagai `since`.
 */
export const SseHelloSchema = z.strictObject({ headSeq: SeqSchema });
export const SseResetSchema = SseHelloSchema;
export type SseHello = z.output<typeof SseHelloSchema>;
