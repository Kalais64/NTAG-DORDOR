import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { audit } from '../../../platform/audit/index.js';
import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import { verifyArgon2id } from '../../../platform/crypto/argon2id.js';
import { uuidv7 } from '../../../platform/db/uuidv7.js';
import { PlatformSettings } from '../../../platform/settings/platform-settings.js';
import type { IntSettingKey } from '../../../platform/settings/platform-settings.js';
import type { TenantContext, Tx } from '../../../platform/tenancy/index.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { pinDeviceThrottle, rolePermission, user } from '../infra/schema.js';
import { AuthSessions } from './auth-sessions.js';
import type { IssuedSession } from './auth-sessions.js';
import { effectiveRole } from './permissions.js';

export interface LoggedInUser {
  id: string;
  displayName: string;
  roleCode: string;
  permissions: string[];
}

export type PinLoginResult =
  | { kind: 'ok'; user: LoggedInUser; session: IssuedSession }
  | { kind: 'invalid'; attemptsLeft: number }
  | { kind: 'locked'; lockedUntil: Date }
  | { kind: 'blocked' }
  | { kind: 'rate_limited'; retryAt: Date }
  | { kind: 'not_in_outlet' };

type Limits = Record<IntSettingKey, number>;
const MIN_MS = 60_000;
const iso = (d: Date) => sql`${d.toISOString()}::timestamptz`;

/** Batas blokir efektif (CORE_IAM-002): tidak pernah di bawah batas kunci sementara. */
export const blockLimit = (l: Limits) =>
  Math.max(l['auth.pin_max_consecutive_failures'], l['auth.pin_max_attempts']);

/**
 * Login PIN kasir (CORE_IAM-001/002, BR-01-9/11). Tenant/outlet/perangkat dari konteks token perangkat. Urutan:
 * throttle perangkat (429, tanpa menghitung) → user di tenant (RLS) → penugasan outlet (403, tanpa menghitung) →
 * blokir (423 tanpa argon2id) → kunci sementara (423) → argon2id → satu `UPDATE … RETURNING` atomik yang menaikkan
 * hitungan kunci + beruntun, mengunci, dan/atau memblokir (blokir menang). Setiap PIN salah / user tak dikenal menaikkan
 * throttle perangkat lewat satu upsert atomik. Hasil dikembalikan, bukan dilempar, agar hitungan + audit ter-commit.
 */
@Injectable()
export class PinLogin {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PlatformSettings) private readonly settings: PlatformSettings,
    @Inject(AuthSessions) private readonly sessions: AuthSessions,
  ) {}

  async execute(ctx: TenantContext, userId: string, pin: string): Promise<PinLoginResult> {
    const outletId = ctx.outletId ?? '';
    const deviceId = ctx.deviceId ?? '';
    const now = this.clock.now();
    const found = await this.db.withTenant(ctx, async (tx) => {
      const limits = await this.settings.ints(tx);
      const [t] = await tx
        .select({ blockedUntil: pinDeviceThrottle.blockedUntil })
        .from(pinDeviceThrottle)
        .where(eq(pinDeviceThrottle.deviceId, deviceId));
      if (t?.blockedUntil && t.blockedUntil > now) return { limits, retryAt: t.blockedUntil };
      const [u] = await tx.select().from(user).where(eq(user.id, userId));
      // Tanpa PIN = tak dikenal (QA-I002-02): tidak membocorkan keberadaan/penugasan, hitungan user tidak disentuh.
      if (u?.status !== 'active' || u.pinHash === null) return { limits };
      const assignment = await effectiveRole(tx, userId, outletId);
      const permissions = assignment
        ? await tx
            .select({ p: rolePermission.permission })
            .from(rolePermission)
            .where(eq(rolePermission.roleId, assignment.roleId))
            .orderBy(asc(rolePermission.permission))
        : [];
      return { limits, u, assignment, permissions: permissions.map((r) => r.p) };
    });

    const { limits, u } = found;
    if (found.retryAt) return { kind: 'rate_limited', retryAt: found.retryAt };
    const max = limits['auth.pin_max_attempts'];
    if (!u) {
      // Tenant lain/nonaktif/tanpa PIN/tak dikenal: hitungan user tidak disentuh, throttle perangkat naik.
      await this.db.withTenant(ctx, (tx) =>
        this.countDeviceFailure(tx, outletId, deviceId, limits, now),
      );
      return { kind: 'invalid', attemptsLeft: max };
    }
    if (!found.assignment) return { kind: 'not_in_outlet' };
    if (u.pinBlockedAt) return { kind: 'blocked' };
    if (u.pinLockedUntil && u.pinLockedUntil > now) {
      return { kind: 'locked', lockedUntil: u.pinLockedUntil };
    }
    const ok = u.pinHash !== null && (await verifyArgon2id(u.pinHash, pin));
    const blockMax = blockLimit(limits);
    const lockUntil = new Date(now.getTime() + limits['auth.pin_lock_minutes'] * MIN_MS);
    const notLocked = sql`(${user.pinLockedUntil} is null or ${user.pinLockedUntil} <= ${iso(now)})`;
    const where = and(
      eq(user.tenantId, ctx.tenantId),
      eq(user.id, userId),
      notLocked,
      isNull(user.pinBlockedAt),
    );
    const returning = {
      count: user.pinFailedCount,
      consecutive: user.pinConsecutiveFailures,
      lockedUntil: user.pinLockedUntil,
      blockedAt: user.pinBlockedAt,
    };

    return this.db.withTenant(ctx, async (tx): Promise<PinLoginResult> => {
      const reachedLock = sql`${user.pinFailedCount} + 1 >= ${max}`;
      const reachedBlock = sql`${user.pinConsecutiveFailures} + 1 >= ${blockMax}`;
      // Sukses hanya bila staf masih aktif dengan hash yang baru diverifikasi (reset PIN / nonaktif paralel → 0 baris).
      const [row] = ok
        ? await tx
            .update(user)
            .set({ pinFailedCount: 0, pinConsecutiveFailures: 0, updatedAt: sql`now()` })
            .where(and(where, eq(user.status, 'active'), eq(user.pinHash, u.pinHash ?? '')))
            .returning(returning)
        : await tx
            .update(user)
            .set({
              pinFailedCount: sql`case when ${reachedLock} then 0 else ${user.pinFailedCount} + 1 end`,
              pinConsecutiveFailures: sql`${user.pinConsecutiveFailures} + 1`,
              pinLockedUntil: sql`case when ${reachedLock} and not (${reachedBlock}) then ${iso(lockUntil)} else ${user.pinLockedUntil} end`,
              pinBlockedAt: sql`case when ${reachedBlock} then ${iso(now)} else null end`,
              updatedAt: sql`now()`,
            })
            .where(where)
            .returning(returning);
      if (!ok) await this.countDeviceFailure(tx, outletId, deviceId, limits, now);

      if (!row) {
        // Dikunci/diblokir percobaan paralel, atau (sukses) PIN direset / staf dinonaktifkan, di antara baca dan update.
        const [cur] = await tx
          .select({
            lockedUntil: user.pinLockedUntil,
            blockedAt: user.pinBlockedAt,
            status: user.status,
            pinHash: user.pinHash,
          })
          .from(user)
          .where(eq(user.id, userId));
        if (ok && (cur?.status !== 'active' || cur.pinHash !== u.pinHash))
          return { kind: 'invalid', attemptsLeft: max };
        if (cur?.blockedAt) return { kind: 'blocked' };
        return { kind: 'locked', lockedUntil: cur?.lockedUntil ?? lockUntil };
      }
      if (ok) {
        // Family sesi baru di transaksi yang sama dengan reset hitungan salah PIN (PLATFORM-005).
        return {
          kind: 'ok',
          session: await this.sessions.start(tx, ctx, u.id, limits),
          user: {
            id: u.id,
            displayName: u.displayName,
            roleCode: found.assignment?.roleCode ?? '',
            permissions: found.permissions,
          },
        };
      }
      // Tenant/outlet/perangkat dari konteks token; staf target = entity (pelaku = perangkat, PLATFORM-011).
      if (row.blockedAt) {
        await audit.record(tx, {
          action: 'auth.pin_blocked',
          entityType: 'iam.user',
          entityId: userId,
          after: { blockedAt: row.blockedAt.toISOString(), maxConsecutiveFailures: blockMax },
        });
        return { kind: 'blocked' };
      }
      if (row.lockedUntil && row.lockedUntil > now) {
        await audit.record(tx, {
          action: 'auth.pin_locked',
          entityType: 'iam.user',
          entityId: userId,
          after: { lockedUntil: row.lockedUntil.toISOString(), maxAttempts: max },
        });
        return { kind: 'locked', lockedUntil: row.lockedUntil };
      }
      return {
        kind: 'invalid',
        attemptsLeft: Math.min(max - row.count, blockMax - row.consecutive),
      };
    });
  }

  /**
   * Satu upsert atomik per percobaan gagal (jendela tetap `auth.pin_lock_minutes`; jendela lewat atau tunda selesai →
   * jendela baru). Hitungan mencapai/melewati batas tanpa tunda aktif (`>=`, QA-I002-03: batas bisa diturunkan di
   * tengah jendela) → `blocked_until` + satu audit (hanya percobaan yang mengubah `blocked_until`, dibanding baris
   * terkunci sebelum upsert); percobaan ini tetap mendapat hasilnya sendiri, tunda berlaku mulai percobaan berikutnya.
   */
  private async countDeviceFailure(
    tx: Tx,
    outletId: string,
    deviceId: string,
    limits: Limits,
    now: Date,
  ): Promise<void> {
    const minutes = limits['auth.pin_lock_minutes'];
    const maxFailures = limits['auth.pin_device_max_failures'];
    const blockedUntil = new Date(now.getTime() + minutes * MIN_MS);
    const fresh = sql`(t.window_started_at + make_interval(mins => ${minutes}) <= ${iso(now)}
      or (t.blocked_until is not null and t.blocked_until <= ${iso(now)}))`;
    const next = sql`case when ${fresh} then 1 else t.failed_count + 1 end`;
    // Baris dipastikan ada lalu dikunci: `prev` = tunda sebelum percobaan ini, stabil sampai commit, sehingga hanya
    // percobaan yang memasang tunda yang mengaudit (balapan paralel berurutan pada kunci baris).
    await tx.execute(sql`
      insert into iam.pin_device_throttle (id, tenant_id, outlet_id, device_id, window_started_at, failed_count)
      values (${uuidv7()}, platform.current_tenant_id(), ${outletId}, ${deviceId}, ${iso(now)}, 0)
      on conflict (tenant_id, device_id) do nothing`);
    const { rows: prev } = await tx.execute<{ blocked_until: string | null }>(sql`
      select blocked_until::text from iam.pin_device_throttle where device_id = ${deviceId} for update`);
    const { rows } = await tx.execute<{
      id: string;
      failed_count: number;
      blocked_until: string | null;
    }>(sql`
      insert into iam.pin_device_throttle as t
        (id, tenant_id, outlet_id, device_id, window_started_at, failed_count)
      values (${uuidv7()}, platform.current_tenant_id(), ${outletId}, ${deviceId}, ${iso(now)}, 1)
      on conflict (tenant_id, device_id) do update set
        window_started_at = case when ${fresh} then ${iso(now)} else t.window_started_at end,
        failed_count = ${next},
        blocked_until = case when ${next} >= ${maxFailures} and (${fresh} or t.blocked_until is null)
                               then ${iso(blockedUntil)}
                             when ${fresh} then null else t.blocked_until end,
        outlet_id = excluded.outlet_id,
        updated_at = now()
      returning id, failed_count, blocked_until::text`);
    const row = rows[0];
    if (!row?.blocked_until || row.blocked_until === (prev[0]?.blocked_until ?? null)) return;
    // entity = baris throttle yang berubah (satu baris per perangkat); pelaku = perangkat (konteks token).
    await audit.record(tx, {
      action: 'auth.pin_device_throttled',
      entityType: 'iam.pin_device_throttle',
      entityId: row.id,
      after: {
        blockedUntil: blockedUntil.toISOString(),
        failedCount: row.failed_count,
        windowMinutes: minutes,
      },
    });
  }
}
