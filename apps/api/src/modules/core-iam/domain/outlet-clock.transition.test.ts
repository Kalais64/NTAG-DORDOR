// CORE_IAM-009 AC1b: malam peralihan jam tutup hari (fungsi murni, tanpa DB/jam palsu).
import { describe, expect, it } from 'vitest';

import { addDays, businessDateFor, businessDay } from './business-date.js';
import type { CutoffSchedule } from './business-date.js';

const OFFSET = { 'Asia/Jakarta': '+07:00', 'Asia/Makassar': '+08:00' } as const;
type Tz = keyof typeof OFFSET;
/** Instan dari jam lokal outlet (`2026-12-08 02:59`). */
const local = (tz: Tz, dateTime: string) =>
  new Date(`${dateTime.replace(' ', 'T')}:00${OFFSET[tz]}`);

const ADVANCE: CutoffSchedule = {
  dayCutoff: '05:00',
  next: { value: '03:00', from: '2026-12-08' },
};
const DELAY: CutoffSchedule = { dayCutoff: '03:00', next: { value: '05:00', from: '2026-12-08' } };

describe('outlet-clock.transition (AC1b)', () => {
  it.each([
    // Dimajukan 05→03 dari 8 Des: hari usaha 7 Des = 22 jam.
    ['Asia/Jakarta', ADVANCE, '2026-12-08 02:59', '2026-12-07', '05:00'],
    ['Asia/Jakarta', ADVANCE, '2026-12-08 03:00', '2026-12-08', '03:00'],
    ['Asia/Jakarta', ADVANCE, '2026-12-08 04:00', '2026-12-08', '03:00'],
    ['Asia/Jakarta', ADVANCE, '2026-12-07 04:59', '2026-12-06', '05:00'],
    ['Asia/Jakarta', ADVANCE, '2026-12-07 05:00', '2026-12-07', '05:00'],
    // Dimundurkan 03→05 dari 8 Des: hari usaha 7 Des = 26 jam.
    ['Asia/Jakarta', DELAY, '2026-12-08 04:00', '2026-12-07', '03:00'],
    ['Asia/Jakarta', DELAY, '2026-12-08 04:59', '2026-12-07', '03:00'],
    ['Asia/Jakarta', DELAY, '2026-12-08 05:00', '2026-12-08', '05:00'],
    ['Asia/Jakarta', DELAY, '2026-12-07 03:00', '2026-12-07', '03:00'],
    // WITA memakai jam lokalnya.
    ['Asia/Makassar', ADVANCE, '2026-12-08 02:59', '2026-12-07', '05:00'],
    ['Asia/Makassar', ADVANCE, '2026-12-08 03:00', '2026-12-08', '03:00'],
    ['Asia/Makassar', DELAY, '2026-12-08 04:59', '2026-12-07', '03:00'],
    ['Asia/Makassar', DELAY, '2026-12-08 05:00', '2026-12-08', '05:00'],
  ] as const)('%s %o @ %s lokal → {%s, %s}', (tz, s, at, businessDate, cutoff) => {
    expect(businessDay(local(tz, at), tz, s)).toEqual({ businessDate, cutoff });
  });

  it('tanpa nilai tertunda = businessDateFor (CORE_SHIFT-001)', () => {
    for (const tz of ['Asia/Jakarta', 'Asia/Makassar'] as const)
      for (const at of [
        '2026-12-08 04:59',
        '2026-12-08 05:00',
        '2026-12-31 23:59',
        '2027-01-01 00:30',
      ])
        expect(businessDay(local(tz, at), tz, { dayCutoff: '05:00', next: null })).toEqual({
          businessDate: businessDateFor(local(tz, at), tz, '05:00'),
          cutoff: '05:00',
        });
  });

  const SWEEP_CASES: readonly [Tz, string, CutoffSchedule][] = (
    ['Asia/Jakarta', 'Asia/Makassar'] as const
  ).flatMap((tz) =>
    (
      [
        ['dimajukan 05→03', ADVANCE],
        ['dimundurkan 03→05', DELAY],
        ['12→00', { dayCutoff: '12:00', next: { value: '00:00', from: '2026-12-08' } }],
        ['00→12', { dayCutoff: '00:00', next: { value: '12:00', from: '2026-12-08' } }],
        ['tetap 04:00', { dayCutoff: '04:00', next: null }],
      ] as const
    ).map(([label, s]): [Tz, string, CutoffSchedule] => [tz, label, s]),
  );

  it.each(SWEEP_CASES)(
    'sapuan per menit 6–10 Des (%s, %s): tepat satu tanggal usaha per instan, tidak mundur, tidak melompat >1 hari',
    (tz, _label, s) => {
      const bad: string[] = [];
      // Memo: hanya ±5 tanggal × 2 jam tutup per jadwal, jadi `start`/`addDays` cukup dihitung sekali per kunci.
      // Dipecah per kombinasi `(tz, jadwal)` agar tiap kasus menguji 7.200 menit (bukan 72.000 dalam 1 batas 5 dtk).
      const starts = new Map<string, number>();
      const start = (d: string, c: string) => {
        const key = `${d} ${c}`;
        let v = starts.get(key);
        if (v === undefined) starts.set(key, (v = local(tz, key).getTime()));
        return v;
      };
      const nextDays = new Map<string, string>();
      const dayAfter = (d: string) => {
        let v = nextDays.get(d);
        if (v === undefined) nextDays.set(d, (v = addDays(d, 1)));
        return v;
      };
      const seen = new Set<string>();
      let prev: string | undefined;
      const end = local(tz, '2026-12-11 00:00').getTime();
      for (let t = local(tz, '2026-12-06 00:00').getTime(); t < end; t += 60_000) {
        const { businessDate: d, cutoff } = businessDay(new Date(t), tz, s);
        // Definisi: start(d) ≤ at < start(d+1), start(d) = tanggal d pukul cutoff(d) lokal.
        const next = dayAfter(d);
        const nextCutoff = s.next && next >= s.next.from ? s.next.value : s.dayCutoff;
        const at = () => `${tz} ${JSON.stringify(s)} ${new Date(t).toISOString()} → ${d}`;
        if (!(start(d, cutoff) <= t && t < start(next, nextCutoff)))
          bad.push(`di luar [start(d), start(d+1)): ${at()}`);
        if (prev !== undefined && d !== prev && d !== dayAfter(prev))
          bad.push(`mundur/melompat dari ${prev}: ${at()}`);
        prev = d;
        seen.add(d);
      }
      const days = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'];
      for (const day of days)
        if (!seen.has(day)) bad.push(`tanggal terlewat ${day}: ${tz} ${JSON.stringify(s)}`);
      expect(bad).toEqual([]);
    },
  );

  it('jam tutup / tanggal berlaku tidak sah → RangeError', () => {
    const at = local('Asia/Jakarta', '2026-12-08 04:00');
    expect(() =>
      businessDay(at, 'Asia/Jakarta', {
        dayCutoff: '05:00',
        next: { value: '5:00', from: '2026-12-08' },
      }),
    ).toThrow(RangeError);
    expect(() =>
      businessDay(at, 'Asia/Jakarta', {
        dayCutoff: '05:00',
        next: { value: '03:00', from: '8 Des' },
      }),
    ).toThrow(RangeError);
  });

  it('addDays melewati akhir bulan, tahun, dan 29 Feb', () => {
    expect([
      addDays('2026-12-31', 1),
      addDays('2027-01-01', -1),
      addDays('2028-02-28', 1),
      addDays('2026-12-08', -3),
    ]).toEqual(['2027-01-01', '2026-12-31', '2028-02-29', '2026-12-05']);
  });
});
