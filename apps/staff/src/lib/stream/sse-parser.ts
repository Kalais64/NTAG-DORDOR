/** Satu pesan SSE utuh (`event` default `message`). */
export interface SseFrame {
  event: string;
  id: string | null;
  data: string;
}

/**
 * Parser `text/event-stream` bertahap (HTML "event stream interpretation"): potongan teks (hasil `TextDecoder`
 * mode `stream`: karakter multi-byte sudah utuh, BOM awal sudah dibuang) boleh terpotong di mana saja, termasuk di
 * antara CR dan LF. Komentar (`: hb`) dan field `retry` diabaikan: klien memakai watchdog dan backoff sendiri.
 */
export function createSseParser(onFrame: (f: SseFrame) => void) {
  let buffer = '';
  let skipLf = false;
  let event = '';
  let id: string | null = null;
  let data: string[] = [];

  const line = (l: string) => {
    if (l === '') {
      if (data.length > 0) onFrame({ event: event || 'message', id, data: data.join('\n') });
      [event, data] = ['', []];
      return;
    }
    const colon = l.indexOf(':');
    if (colon === 0) return;
    const field = colon === -1 ? l : l.slice(0, colon);
    const value = colon === -1 ? '' : l.slice(colon + (l[colon + 1] === ' ' ? 2 : 1));
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
    else if (field === 'id' && !value.includes('\0')) id = value;
  };

  return (chunk: string) => {
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (skipLf && ch === '\n') {
        skipLf = false;
        start = i + 1;
        continue;
      }
      skipLf = false;
      if (ch !== '\r' && ch !== '\n') continue;
      line(buffer + chunk.slice(start, i));
      buffer = '';
      skipLf = ch === '\r';
      start = i + 1;
    }
    buffer += chunk.slice(start);
  };
}
