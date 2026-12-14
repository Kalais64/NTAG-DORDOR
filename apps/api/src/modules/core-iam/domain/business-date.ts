const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const formatters = new Map<string, Intl.DateTimeFormat>();
/** Tanggal + jam lokal `timezone` dari `at`; zona waktu IANA lewat `Intl` (ICU Node), tanpa offset tetap. */
export function localParts(at: Date, timezone: string): { date: string; time: string } {
  let f = formatters.get(timezone);
  if (!f) {
    // Locale `sv-SE` memformat ISO `YYYY-MM-DD HH:MM` (~5× lebih cepat dari `formatToParts` + `find`).
    f = new Intl.DateTimeFormat('sv-SE', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timezone, f);
  }
  const s = f.format(at);
  if (s.length === 16 && s[4] === '-' && s[7] === '-' && s[10] === ' ' && s[13] === ':') {
    return { date: s.slice(0, 10), time: s.slice(11, 16) };
  }
  const parts = f.formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
  };
}

/** `YYYY-MM-DD` + `days`; Date.UTC menormalkan pergantian bulan/tahun. */
export function addDays(date: string, days: number): string {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Jam tutup hari outlet: `dayCutoff` berlaku sampai `next.from − 1`, `next.value` mulai tanggal usaha `next.from`. */
export interface CutoffSchedule {
  dayCutoff: string;
  next: { value: string; from: string } | null;
}

/** Jam tutup yang berlaku untuk tanggal usaha `date`. */
export function cutoffOn(s: CutoffSchedule, date: string): string {
  return s.next && date >= s.next.from ? s.next.value : s.dayCutoff;
}

/**
 * Tanggal usaha instan `at` (BR-09-1, CORE_IAM-009). `start(d)` = tanggal `d` pukul `cutoffOn(d)` lokal; hasil = satu-
 * satunya `d` dengan `start(d) ≤ at < start(d+1)`. Karena jam tutup 00:00–12:00, `d` ∈ {tanggal lokal L, L−1}: `L` bila
 * jam lokal ≥ `cutoffOn(L)`. Malam peralihan: hari usaha `from − 1` berakhir di `start(from)` dengan jam baru (12–36 jam).
 * Fungsi murni; WIB/WITA/WIT tanpa DST sehingga jam lokal cukup dibandingkan sebagai `HH:MM`.
 */
export function businessDay(
  at: Date,
  timezone: string,
  s: CutoffSchedule,
): { businessDate: string; cutoff: string } {
  if (!HHMM.test(s.dayCutoff)) throw new RangeError(`dayCutoff tidak sah: '${s.dayCutoff}'`);
  if (s.next) {
    if (!HHMM.test(s.next.value)) throw new RangeError(`dayCutoff tidak sah: '${s.next.value}'`);
    if (!DATE.test(s.next.from))
      throw new RangeError(`tanggal berlaku tidak sah: '${s.next.from}'`);
  }
  const local = localParts(at, timezone);
  const businessDate = local.time >= cutoffOn(s, local.date) ? local.date : addDays(local.date, -1);
  return { businessDate, cutoff: cutoffOn(s, businessDate) };
}

/**
 * Tanggal usaha dengan satu jam tutup tetap (BR-09-1, BR-03-11, CORE_SHIFT-001): tanggal lokal `timezone` dari `at`,
 * mundur satu hari bila jam lokal < `dayCutoff` (`HH:MM`). Sama dengan `businessDay` tanpa nilai tertunda.
 */
export function businessDateFor(at: Date, timezone: string, dayCutoff: string): string {
  return businessDay(at, timezone, { dayCutoff, next: null }).businessDate;
}
