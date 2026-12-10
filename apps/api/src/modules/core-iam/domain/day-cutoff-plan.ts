import { OFFLINE_PIN_WINDOW_HOURS } from '@seduhin/contracts';

import { addDays, businessDay, cutoffOn, localParts } from './business-date.js';
import type { CutoffSchedule } from './business-date.js';

/**
 * Hari sesudah peralihan jam tutup berlaku sebelum boleh dikonsolidasi / diubah lagi: instan tertua yang masih bisa
 * disinkron dari perangkat offline = batas atas `auth.offline_pin_window_hours` (ERD §5), dibulatkan ke atas per hari.
 */
export const DAY_CUTOFF_SETTLE_DAYS = Math.ceil(OFFLINE_PIN_WINDOW_HOURS.max / 24);

/** Peralihan yang sudah berlaku ≥ `DAY_CUTOFF_SETTLE_DAYS` hari sebelum `today` dipindah ke `dayCutoff`. */
export function consolidate(s: CutoffSchedule, today: string): CutoffSchedule {
  return s.next && s.next.from <= addDays(today, -DAY_CUTOFF_SETTLE_DAYS)
    ? { dayCutoff: s.next.value, next: null }
    : s;
}

export type DayCutoffPlan =
  { ok: true; schedule: CutoffSchedule } | { ok: false; availableFrom: string };

/**
 * Jadwal jam tutup sesudah PATCH (CORE_IAM-009, BR-09-1), murni. `at` + `timezone` menjamin hari usaha berjalan
 * (`businessDay(at, timezone, schedule)`) tidak pernah bergeser retroaktif:
 * 1. Konsolidasi: peralihan yang berlaku ≥ `DAY_CUTOFF_SETTLE_DAYS` hari lalu dipindah ke `dayCutoff` (hasil
 *    `businessDay` untuk instan sesudahnya tidak berubah).
 * 2. `value` (opsional):
 *    - `earliestFrom` = `today + 1`, atau `today + 2` bila `start(today + 1)` dengan jam baru sudah ≤ `at` (dini hari
 *      sebelum jam tutup lama, QA-SET-03).
 *    - Tertunda (`from > today`): bila `at` sudah berada di ekor perpanjangan hari (`local.date === from &&
 *      local.time >= cur.dayCutoff`), jam baru harus > `local.time` (selain itu ditolak `availableFrom`); bila belum,
 *      sama dengan `dayCutoff` membatalkan tertunda, selain itu menimpa nilai tertunda dengan `from` ≥ `earliestFrom`.
 *    - Sama dengan jam yang berlaku → tanpa perubahan; peralihan dalam jendela 3 hari → ditolak `availableFrom`;
 *      selain itu tertunda mulai `earliestFrom`.
 */
export function planDayCutoff(
  s: CutoffSchedule,
  at: Date,
  timezone: string,
  value: string | undefined,
): DayCutoffPlan {
  const { businessDate: today } = businessDay(at, timezone, s);
  const cur = consolidate(s, today);
  if (value === undefined) return { ok: true, schedule: cur };

  const local = localParts(at, timezone);
  const tomorrow = addDays(today, 1);
  const earliestFrom =
    tomorrow === local.date && value <= local.time ? addDays(today, 2) : tomorrow;

  if (cur.next && cur.next.from > today) {
    if (value === cur.next.value) return { ok: true, schedule: cur };
    if (local.date === cur.next.from && local.time >= cur.dayCutoff) {
      if (value <= local.time)
        return { ok: false, availableFrom: addDays(cur.next.from, DAY_CUTOFF_SETTLE_DAYS) };
      return {
        ok: true,
        schedule: { dayCutoff: cur.dayCutoff, next: { value, from: cur.next.from } },
      };
    }
    if (value === cur.dayCutoff)
      return { ok: true, schedule: { dayCutoff: cur.dayCutoff, next: null } };
    const from = cur.next.from > earliestFrom ? cur.next.from : earliestFrom;
    return { ok: true, schedule: { dayCutoff: cur.dayCutoff, next: { value, from } } };
  }

  if (value === cutoffOn(cur, today)) return { ok: true, schedule: cur };
  if (cur.next) return { ok: false, availableFrom: addDays(cur.next.from, DAY_CUTOFF_SETTLE_DAYS) };
  return {
    ok: true,
    schedule: { dayCutoff: cur.dayCutoff, next: { value, from: earliestFrom } },
  };
}
