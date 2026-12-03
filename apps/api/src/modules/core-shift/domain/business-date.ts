const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Tanggal usaha (BR-09-1, BR-03-11): tanggal lokal `timezone` dari `at` (jam server), mundur satu hari bila jam lokal
 * < `dayCutoff` (`HH:MM`). Fungsi murni; zona waktu IANA lewat `Intl` (ICU Node), tanpa offset tetap.
 */
export function businessDateFor(at: Date, timezone: string, dayCutoff: string): string {
  if (!HHMM.test(dayCutoff)) throw new RangeError(`dayCutoff tidak sah: '${dayCutoff}'`);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';
  const beforeCutoff = `${get('hour')}:${get('minute')}` < dayCutoff;
  const day = Number(get('day')) - (beforeCutoff ? 1 : 0);
  // Date.UTC menormalkan hari ke-0 menjadi akhir bulan sebelumnya (termasuk pergantian tahun).
  return new Date(Date.UTC(Number(get('year')), Number(get('month')) - 1, day))
    .toISOString()
    .slice(0, 10);
}
