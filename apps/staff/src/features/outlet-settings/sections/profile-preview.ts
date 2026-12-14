import { UNICODE_LINE_BREAK } from '@seduhin/contracts';

export type ReceiptColumns = 32 | 48;

export interface ReceiptPreviewInput {
  name: string;
  npwpd: string;
  receiptHeader: string;
  receiptFooter: string;
}

function wrapLine(line: string, cols: number): string[] {
  if (line.length === 0) return [''];
  const out: string[] = [];
  for (let i = 0; i < line.length; i += cols) out.push(line.slice(i, i + cols));
  return out;
}

function centerText(text: string, cols: number): string[] {
  return wrapLine(text, cols).map((part) => {
    const pad = Math.max(0, Math.floor((cols - part.length) / 2));
    return `${' '.repeat(pad)}${part}`;
  });
}

function rowText(left: string, right: string, cols: number): string {
  const gap = Math.max(1, cols - left.length - right.length);
  const clipped = left.slice(0, Math.max(1, cols - right.length - 1));
  return `${clipped}${' '.repeat(gap)}${right}`;
}

function splitAndCenter(text: string, cols: number): string[] {
  if (text.length === 0) return [];
  return text.split(UNICODE_LINE_BREAK).flatMap((line) => centerText(line, cols));
}

/**
 * Pratinjau teks struk lokal untuk lebar 32 kolom (58 mm) atau 48 kolom (80 mm), tanpa request server.
 * Pemecahan baris memakai `UNICODE_LINE_BREAK` dari kontrak agar konsisten dengan validasi API.
 */
export function formatReceiptPreview(input: ReceiptPreviewInput, cols: ReceiptColumns): string {
  const sep = '-'.repeat(cols);
  const lines: string[] = [...centerText(input.name.trim() || 'Nama Outlet', cols)];
  const npwpd = input.npwpd.trim();
  if (npwpd.length > 0) lines.push(...centerText(`NPWPD: ${npwpd}`, cols));
  if (input.receiptHeader.length > 0) lines.push(...splitAndCenter(input.receiptHeader, cols));
  lines.push(
    sep,
    rowText('1x Aren Palm Latte', 'Rp32.000', cols),
    rowText('PB1 10%', 'Rp3.200', cols),
    rowText('Total', 'Rp35.200', cols),
    sep,
  );
  if (input.receiptFooter.length > 0) lines.push(...splitAndCenter(input.receiptFooter, cols));
  return lines.join('\n');
}

const dateFmt = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** Format tanggal usaha `YYYY-MM-DD` → `8 Des 2026` (UTC agar tidak bergeser oleh zona perangkat). */
export function formatBusinessDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return isoDate;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(date.getTime()) ? isoDate : dateFmt.format(date);
}
