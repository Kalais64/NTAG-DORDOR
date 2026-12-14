/**
 * Sanitasi teks untuk printer termal ESC/POS dan HTML struk (tindak lanjut QA-POS006-01, ADR-004).
 * Membuang seluruh karakter kontrol C0 (`0x00–0x1F`, termasuk NUL, CR/LF, ESC `0x1B`, GS `0x1D`),
 * DEL (`0x7F`), C1 (`0x80–0x9F`, termasuk NEL `0x85` & CSI `0x9B`), serta pemisah baris Unicode
 * `U+2028` (LS) dan `U+2029` (PS).
 */
export function sanitizeEscPosText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      continue;
    }
    out += text.charAt(i);
  }
  return out;
}

const ASCII_REPLACEMENTS: Readonly<Record<string, string>> = {
  '\u00a0': ' ',
  '\u00d7': 'x',
  '\u2013': '-',
  '\u2014': '-',
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2022': '*',
  '\u2026': '...',
  '\u2212': '-',
  '\u00b7': '.',
};

/**
 * Sanitasi + transliterasi teks menjadi ASCII cetak murni (`0x20–0x7E`) untuk stream byte ESC/POS.
 * Menjamin 0 byte kontrol tak sah (C0/DEL/C1) dan 0 byte non-ASCII mentah berasal dari data teks.
 */
export function toEscPosAscii(text: string): string {
  const sanitized = sanitizeEscPosText(text);
  let replaced = '';
  for (const ch of sanitized) {
    replaced += ASCII_REPLACEMENTS[ch] ?? ch;
  }
  const normalized = replaced.normalize('NFKD');
  let out = '';
  for (const ch of normalized) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    // Buang combining diacritical marks (U+0300..U+036F) hasil NFKD agar `café` → `cafe`.
    if (cp >= 0x0300 && cp <= 0x036f) continue;
    if (cp >= 0x20 && cp <= 0x7e) {
      out += ch;
    } else if (cp > 0x7e) {
      out += '?';
    }
  }
  return out;
}
