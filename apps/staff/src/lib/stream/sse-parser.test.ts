import { describe, expect, it } from 'vitest';

import { createSseParser, type SseFrame } from './sse-parser';

/** Kirim `bytes` ke parser lewat `TextDecoder` mode stream, dipotong di setiap indeks `cuts`. */
function feed(bytes: Uint8Array, cuts: number[]) {
  const frames: SseFrame[] = [];
  const push = createSseParser((f) => frames.push(f));
  const decoder = new TextDecoder();
  let prev = 0;
  for (const c of [...cuts, bytes.length]) {
    push(decoder.decode(bytes.slice(prev, c), { stream: true }));
    prev = c;
  }
  return frames;
}

const STREAM =
  '﻿event: hello\r\ndata: {"headSeq":3}\r\n\r\n' +
  ': hb\r\n\r\n' +
  'id: 4\revent: ShiftOpened\rdata: {"ref":"Kopi Susu ☕ — Rp18.000"}\r\r' +
  'id: 5\nevent: OrderPaid\ndata:baris1\ndata: baris2\nretry: 10\nunknown: x\n\n' +
  'data: tanpa-event\n\n' +
  'event: kosong\n\n';
const EXPECTED: SseFrame[] = [
  { event: 'hello', id: null, data: '{"headSeq":3}' },
  { event: 'ShiftOpened', id: '4', data: '{"ref":"Kopi Susu ☕ — Rp18.000"}' },
  { event: 'OrderPaid', id: '5', data: 'baris1\nbaris2' },
  { event: 'message', id: '5', data: 'tanpa-event' },
];

describe('parser SSE bertahap [PLATFORM-008]', () => {
  const bytes = new TextEncoder().encode(STREAM);

  it('satu potongan utuh: BOM dibuang (TextDecoder), CRLF/CR/LF, data multi-baris, komentar & retry diabaikan', () => {
    expect(feed(bytes, [])).toEqual(EXPECTED);
  });

  it('dipotong di SETIAP posisi byte (tengah baris, di antara CR dan LF, tengah karakter UTF-8)', () => {
    for (let i = 1; i < bytes.length; i++)
      expect(feed(bytes, [i]), `potong di ${String(i)}`).toEqual(EXPECTED);
  });

  it('satu byte per potongan', () => {
    expect(
      feed(
        bytes,
        Array.from({ length: bytes.length - 1 }, (_, i) => i + 1),
      ),
    ).toEqual(EXPECTED);
  });

  it('CR di akhir potongan lalu LF di awal potongan berikut = satu akhir baris, bukan baris kosong', () => {
    const frames: SseFrame[] = [];
    const push = createSseParser((f) => frames.push(f));
    push('data: a\r');
    push('\ndata: b\r');
    push('\n\r');
    push('\n');
    expect(frames).toEqual([{ event: 'message', id: null, data: 'a\nb' }]);
  });
});
