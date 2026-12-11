// CORE_IAM-009: jadwal jam tutup sesudah PATCH (konsolidasi, tertunda, jendela 3 hari, dini hari), fungsi murni.
import { OFFLINE_PIN_WINDOW_HOURS } from '@seduhin/contracts';
import { describe, expect, it } from 'vitest';

import { businessDay } from './business-date.js';
import type { CutoffSchedule } from './business-date.js';
import { DAY_CUTOFF_SETTLE_DAYS, consolidate, planDayCutoff } from './day-cutoff-plan.js';

const TZ = 'Asia/Jakarta';
const wib = (s: string) => new Date(`${s.replace(' ', 'T')}:00+07:00`);
const PENDING: CutoffSchedule = {
  dayCutoff: '05:00',
  next: { value: '03:00', from: '2026-12-08' },
};

describe('planDayCutoff (BR-09-1)', () => {
  it('jeda = ceil(batas atas auth.offline_pin_window_hours / 24) = 3 hari', () => {
    expect(DAY_CUTOFF_SETTLE_DAYS).toBe(Math.ceil(OFFLINE_PIN_WINDOW_HOURS.max / 24));
    expect(DAY_CUTOFF_SETTLE_DAYS).toBe(3);
  });

  it('tanpa tertunda → tertunda mulai besok; jam sama → tanpa perubahan', () => {
    const s = { dayCutoff: '05:00', next: null };
    expect(planDayCutoff(s, wib('2026-12-07 10:00'), TZ, '03:00')).toEqual({
      ok: true,
      schedule: PENDING,
    });
    expect(planDayCutoff(s, wib('2026-12-07 10:00'), TZ, '05:00')).toEqual({
      ok: true,
      schedule: s,
    });
  });

  it('tertunda ditimpa (tanggal sama); kembali ke jam sekarang = dibatalkan', () => {
    expect(planDayCutoff(PENDING, wib('2026-12-07 10:00'), TZ, '04:00')).toEqual({
      ok: true,
      schedule: { dayCutoff: '05:00', next: { value: '04:00', from: '2026-12-08' } },
    });
    expect(planDayCutoff(PENDING, wib('2026-12-07 10:00'), TZ, '05:00')).toEqual({
      ok: true,
      schedule: { dayCutoff: '05:00', next: null },
    });
  });

  it('peralihan berlaku < 3 hari → ditolak availableFrom = from + 3; jam yang sama tetap 200', () => {
    for (const day of ['2026-12-08', '2026-12-09', '2026-12-10'])
      expect(planDayCutoff(PENDING, wib(`${day} 10:00`), TZ, '04:00')).toEqual({
        ok: false,
        availableFrom: '2026-12-11',
      });
    expect(planDayCutoff(PENDING, wib('2026-12-09 10:00'), TZ, '03:00')).toEqual({
      ok: true,
      schedule: PENDING,
    });
  });

  it('konsolidasi pada from + 3: pasangan dipindah ke day_cutoff, perubahan baru diterima', () => {
    expect(consolidate(PENDING, '2026-12-10')).toBe(PENDING);
    expect(consolidate(PENDING, '2026-12-11')).toEqual({ dayCutoff: '03:00', next: null });
    expect(planDayCutoff(PENDING, wib('2026-12-11 10:00'), TZ, undefined)).toEqual({
      ok: true,
      schedule: { dayCutoff: '03:00', next: null },
    });
    expect(planDayCutoff(PENDING, wib('2026-12-11 10:00'), TZ, '04:00')).toEqual({
      ok: true,
      schedule: { dayCutoff: '03:00', next: { value: '04:00', from: '2026-12-12' } },
    });
  });

  it('dini hari sebelum jam tutup lama: memajukan jam ≤ waktu lokal → from = today + 2, hari berjalan tetap (QA-SET-03)', () => {
    const s: CutoffSchedule = { dayCutoff: '05:00', next: null };
    const now = wib('2026-12-11 04:30');
    expect(businessDay(now, TZ, s)).toEqual({ businessDate: '2026-12-10', cutoff: '05:00' });

    for (const nextCutoff of ['00:00', '03:00', '04:30']) {
      const plan = planDayCutoff(s, now, TZ, nextCutoff);
      expect(plan).toEqual({
        ok: true,
        schedule: { dayCutoff: '05:00', next: { value: nextCutoff, from: '2026-12-12' } },
      });
      expect(plan.ok && businessDay(now, TZ, plan.schedule)).toEqual({
        businessDate: '2026-12-10',
        cutoff: '05:00',
      });
    }

    // Jam baru masih di masa depan (> 04:30) → tetap berlaku mulai 2026-12-11 (today + 1) tanpa geser hari berjalan.
    for (const nextCutoff of ['04:31', '06:00']) {
      const plan = planDayCutoff(s, now, TZ, nextCutoff);
      expect(plan).toEqual({
        ok: true,
        schedule: { dayCutoff: '05:00', next: { value: nextCutoff, from: '2026-12-11' } },
      });
      expect(plan.ok && businessDay(now, TZ, plan.schedule)).toEqual({
        businessDate: '2026-12-10',
        cutoff: '05:00',
      });
    }
  });

  it('menimpa tertunda pada dini hari & ekor perpanjangan tidak pernah menggeser businessDate berjalan', () => {
    const extended: CutoffSchedule = {
      dayCutoff: '05:00',
      next: { value: '06:00', from: '2026-12-11' },
    };
    // 04:30 WIB (< 05:00): memajukan ke 00:00 menggeser from ke 2026-12-12; membatalkan ke 05:00 aman.
    const moved = planDayCutoff(extended, wib('2026-12-11 04:30'), TZ, '00:00');
    expect(moved).toEqual({
      ok: true,
      schedule: { dayCutoff: '05:00', next: { value: '00:00', from: '2026-12-12' } },
    });
    expect(moved.ok && businessDay(wib('2026-12-11 04:30'), TZ, moved.schedule)).toEqual({
      businessDate: '2026-12-10',
      cutoff: '05:00',
    });
    expect(planDayCutoff(extended, wib('2026-12-11 04:30'), TZ, '05:00')).toEqual({
      ok: true,
      schedule: { dayCutoff: '05:00', next: null },
    });

    // 05:30 WIB (sudah di ekor perpanjangan 05:00..06:00): jam ≤ 05:30 ditolak 409 agar hari 10 Des tak terpotong;
    // memundurkan ke 07:00 tetap sah.
    expect(planDayCutoff(extended, wib('2026-12-11 05:30'), TZ, '05:00')).toEqual({
      ok: false,
      availableFrom: '2026-12-14',
    });
    expect(planDayCutoff(extended, wib('2026-12-11 05:30'), TZ, '03:00')).toEqual({
      ok: false,
      availableFrom: '2026-12-14',
    });
    const pushed = planDayCutoff(extended, wib('2026-12-11 05:30'), TZ, '07:00');
    expect(pushed).toEqual({
      ok: true,
      schedule: { dayCutoff: '05:00', next: { value: '07:00', from: '2026-12-11' } },
    });
    expect(pushed.ok && businessDay(wib('2026-12-11 05:30'), TZ, pushed.schedule)).toEqual({
      businessDate: '2026-12-10',
      cutoff: '05:00',
    });
  });

  it('invarian BR-09-1: setiap hasil ok:true menjaga businessDate & cutoff tetap sama pada instan now', () => {
    const cutoffs = ['00:00', '03:00', '05:00', '08:00', '12:00'];
    const schedules: CutoffSchedule[] = [
      ...cutoffs.map((dayCutoff) => ({ dayCutoff, next: null })),
      { dayCutoff: '05:00', next: { value: '08:00', from: '2026-12-11' } },
      { dayCutoff: '05:00', next: { value: '00:00', from: '2026-12-12' } },
    ];
    const shifts: string[] = [];
    for (const s of schedules) {
      for (let h = 0; h < 24; h++) {
        for (const m of ['00', '30']) {
          const at = wib(`2026-12-11 ${String(h).padStart(2, '0')}:${m}`);
          const before = businessDay(at, TZ, s);
          for (const v of cutoffs) {
            const plan = planDayCutoff(s, at, TZ, v);
            if (!plan.ok) continue;
            const after = businessDay(at, TZ, plan.schedule);
            if (after.businessDate !== before.businessDate || after.cutoff !== before.cutoff)
              shifts.push(
                `${at.toISOString()} ${v}: ${before.businessDate} -> ${after.businessDate}`,
              );
          }
        }
      }
    }
    expect(shifts).toEqual([]);
  });
});
