// CORE_IAM-009: jadwal jam tutup sesudah PATCH (konsolidasi, tertunda, jendela 3 hari), fungsi murni.
import { OFFLINE_PIN_WINDOW_HOURS } from '@seduhin/contracts';
import { describe, expect, it } from 'vitest';

import { DAY_CUTOFF_SETTLE_DAYS, consolidate, planDayCutoff } from './day-cutoff-plan.js';

const PENDING = { dayCutoff: '05:00', next: { value: '03:00', from: '2026-12-08' } };

describe('planDayCutoff (BR-09-1)', () => {
  it('jeda = ceil(batas atas auth.offline_pin_window_hours / 24) = 3 hari', () => {
    expect(DAY_CUTOFF_SETTLE_DAYS).toBe(Math.ceil(OFFLINE_PIN_WINDOW_HOURS.max / 24));
    expect(DAY_CUTOFF_SETTLE_DAYS).toBe(3);
  });

  it('tanpa tertunda → tertunda mulai besok; jam sama → tanpa perubahan', () => {
    const s = { dayCutoff: '05:00', next: null };
    expect(planDayCutoff(s, '2026-12-07', '03:00')).toEqual({ ok: true, schedule: PENDING });
    expect(planDayCutoff(s, '2026-12-07', '05:00')).toEqual({ ok: true, schedule: s });
  });

  it('tertunda ditimpa (tanggal sama); kembali ke jam sekarang = dibatalkan', () => {
    expect(planDayCutoff(PENDING, '2026-12-07', '04:00')).toEqual({
      ok: true,
      schedule: { dayCutoff: '05:00', next: { value: '04:00', from: '2026-12-08' } },
    });
    expect(planDayCutoff(PENDING, '2026-12-07', '05:00')).toEqual({
      ok: true,
      schedule: { dayCutoff: '05:00', next: null },
    });
  });

  it('peralihan berlaku < 3 hari → ditolak availableFrom = from + 3; jam yang sama tetap 200', () => {
    for (const today of ['2026-12-08', '2026-12-09', '2026-12-10'])
      expect(planDayCutoff(PENDING, today, '04:00')).toEqual({
        ok: false,
        availableFrom: '2026-12-11',
      });
    expect(planDayCutoff(PENDING, '2026-12-09', '03:00')).toEqual({ ok: true, schedule: PENDING });
  });

  it('konsolidasi pada from + 3: pasangan dipindah ke day_cutoff, perubahan baru diterima', () => {
    expect(consolidate(PENDING, '2026-12-10')).toBe(PENDING);
    expect(consolidate(PENDING, '2026-12-11')).toEqual({ dayCutoff: '03:00', next: null });
    expect(planDayCutoff(PENDING, '2026-12-11', undefined)).toEqual({
      ok: true,
      schedule: { dayCutoff: '03:00', next: null },
    });
    expect(planDayCutoff(PENDING, '2026-12-11', '04:00')).toEqual({
      ok: true,
      schedule: { dayCutoff: '03:00', next: { value: '04:00', from: '2026-12-12' } },
    });
  });
});
