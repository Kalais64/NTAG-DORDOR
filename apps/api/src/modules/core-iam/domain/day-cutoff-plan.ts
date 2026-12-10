import { OFFLINE_PIN_WINDOW_HOURS } from '@seduhin/contracts';

import { addDays, cutoffOn } from './business-date.js';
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
 * Jadwal jam tutup sesudah PATCH (CORE_IAM-009, BR-09-1), murni. `today` = tanggal usaha `now` menurut jadwal lama.
 * 1. Konsolidasi: peralihan yang berlaku ≥ `DAY_CUTOFF_SETTLE_DAYS` hari lalu dipindah ke `dayCutoff` (hasil
 *    `businessDay` untuk instan sesudahnya tidak berubah).
 * 2. `value` (opsional): tertunda (`from` > today) → ditimpa (sama dengan jam sekarang = dibatalkan); sama dengan jam
 *    yang berlaku → tanpa perubahan; peralihan masih dalam jendela → ditolak `availableFrom`; selain itu tertunda
 *    mulai `today + 1`.
 */
export function planDayCutoff(
  s: CutoffSchedule,
  today: string,
  value: string | undefined,
): DayCutoffPlan {
  const cur = consolidate(s, today);
  if (value === undefined) return { ok: true, schedule: cur };
  if (cur.next && cur.next.from > today) {
    const next = value === cur.dayCutoff ? null : { value, from: cur.next.from };
    return { ok: true, schedule: { dayCutoff: cur.dayCutoff, next } };
  }
  if (value === cutoffOn(cur, today)) return { ok: true, schedule: cur };
  if (cur.next) return { ok: false, availableFrom: addDays(cur.next.from, DAY_CUTOFF_SETTLE_DAYS) };
  return {
    ok: true,
    schedule: { dayCutoff: cur.dayCutoff, next: { value, from: addDays(today, 1) } },
  };
}
