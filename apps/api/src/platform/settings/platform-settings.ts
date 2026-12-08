import { inArray } from 'drizzle-orm';

import type { Clock } from '../clock/clock.js';
import { platformSetting } from '../tenancy/schema.js';
import type { Tx } from '../tenancy/with-tenant.js';

/** Setelan platform integer (Katalog setelan ERD §5): default + rentang sah. Nilai di luar rentang → default. */
const INT_SETTINGS = {
  'auth.pin_max_attempts': { fallback: 5, min: 3, max: 10 },
  'auth.pin_lock_minutes': { fallback: 15, min: 5, max: 60 },
  // CORE_IAM-002: blokir gagal beruntun (efektif = max(nilai, pin_max_attempts)) + throttle perangkat.
  'auth.pin_max_consecutive_failures': { fallback: 10, min: 3, max: 10 },
  'auth.pin_device_max_failures': { fallback: 20, min: 10, max: 100 },
  // PLATFORM-005: sesi PIN POS (refresh token).
  'auth.pos_refresh_idle_hours': { fallback: 4, min: 1, max: 12 },
  'auth.pos_session_max_hours': { fallback: 16, min: 8, max: 24 },
  'auth.refresh_reuse_grace_seconds': { fallback: 30, min: 0, max: 60 },
  // CORE_IAM-005: sesi backoffice (ERD §5).
  'auth.backoffice_refresh_idle_hours': { fallback: 168, min: 1, max: 720 },
  'auth.backoffice_session_max_hours': { fallback: 720, min: 24, max: 720 },
  // PLATFORM-008: batas stream SSE.
  'sse.max_streams_per_outlet': { fallback: 20, min: 5, max: 100 },
  'sse.max_streams_per_process': { fallback: 500, min: 100, max: 5000 },
} as const;
export type IntSettingKey = keyof typeof INT_SETTINGS;
const KEYS = Object.keys(INT_SETTINGS) as IntSettingKey[];
const TTL_MS = 60_000;

/**
 * Pembaca `platform.platform_setting` dengan cache ≤60 dtk (CORE_IAM-001). Dibaca lewat `tx` milik pemanggil
 * (di dalam `withTenant`), karena koneksi API hanya role `app`.
 */
export class PlatformSettings {
  private cache: { at: number; values: Record<IntSettingKey, number> } | undefined;

  constructor(private readonly clock: Clock) {}

  async ints(tx: Tx): Promise<Record<IntSettingKey, number>> {
    const now = this.clock.now().getTime();
    if (this.cache && now - this.cache.at >= 0 && now - this.cache.at < TTL_MS) {
      return this.cache.values;
    }
    const rows = await tx
      .select({ key: platformSetting.key, value: platformSetting.value })
      .from(platformSetting)
      .where(inArray(platformSetting.key, KEYS));
    const values = {} as Record<IntSettingKey, number>;
    for (const key of KEYS) {
      const { fallback, min, max } = INT_SETTINGS[key];
      const raw = rows.find((r) => r.key === key)?.value;
      values[key] =
        Number.isInteger(raw) && Number(raw) >= min && Number(raw) <= max ? Number(raw) : fallback;
    }
    this.cache = { at: now, values };
    return values;
  }
}
