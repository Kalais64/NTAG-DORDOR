import { randomBytes } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, ne, sql } from 'drizzle-orm';

import { AccountAuth } from '../../../platform/account/account-auth.js';
import type { AccountAuthState } from '../../../platform/account/account-auth.js';
import { audit } from '../../../platform/audit/index.js';
import {
  TokenService,
  USER_STATUS_PORT,
  hashRefreshToken,
  newRefreshToken,
} from '../../../platform/auth/index.js';
import type { BackofficePrincipal, UserStatusPort } from '../../../platform/auth/index.js';
import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import { uuidv7 } from '../../../platform/db/uuidv7.js';
import { PlatformSettings } from '../../../platform/settings/platform-settings.js';
import type { IntSettingKey } from '../../../platform/settings/platform-settings.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import type { TenantContext, Tx } from '../../../platform/tenancy/index.js';
import { authSession } from '../infra/schema.js';

const HOUR = 3_600_000;
/** Batas ulang `lockUserFamilies` (tiap ulang = login paralel baru user yang sama; normalnya 1). */
const LOCK_ATTEMPTS = 5;

/** Sinyal internal `lockUserFamilies`: daftar berubah → rollback savepoint, ulangi dengan daftar baru. */
class UnstableFamilies extends Error {
  constructor(readonly families: string[]) {
    super('daftar family berubah');
  }
}

export interface IssuedSession {
  refreshToken: string;
  /** Batas pakai refresh token ini: min(`expires_at`, `family_expires_at`). */
  refreshExpiresAt: Date;
}

/**
 * Dikembalikan, bukan dilempar: pencabutan family + audit ter-commit dulu, controller membalas 401 sesudahnya.
 * `invalid` = tak dikenal/tenant lain/perangkat lain/kedaluwarsa/sudah dicabut (tanpa perubahan data); `reuse_detected`
 * = family dicabut + audit `auth.refresh_reuse`; `revoked` = staf nonaktif / akun berubah → family dicabut +
 * `auth.session_revoked`.
 */
export type RefreshResult =
  | { kind: 'ok'; userId: string; familyId: string; session: IssuedSession }
  | { kind: 'invalid' | 'reuse_detected' | 'revoked' };

type Session = typeof authSession.$inferSelect;
type Limits = Record<IntSettingKey, number>;
type Family = Pick<Session, 'userId' | 'deviceId' | 'kind' | 'familyId' | 'familyExpiresAt'> &
  Pick<Session, 'accountId' | 'accountTokenVersion'>;

/**
 * Sesi refresh token (PLATFORM-005, ERD §3 `iam.auth_session`): `pos_pin` (terikat perangkat) dan `backoffice`
 * (terikat akun + `token_version`, CORE_IAM-005). Rotasi sekali pakai, tenggang sekali untuk kirim ulang jaringan,
 * deteksi pakai ulang → seluruh family `revoked`. Tenant dari konteks token (AuthGuard); token di tenant lain tidak
 * terlihat (RLS).
 *
 * Konkurensi (QA-P005-01): refresh & logout (kedua kind) mengambil kunci family (`iam.auth_session_family_lock`,
 * advisory lock transaksi per tenant+family) lalu membaca ulang token, jadi keputusan rotasi/tenggang/cabut dibuat atas
 * state yang stabil dan pencabutan selalu melihat token yang terbit oleh rotasi sebelumnya. Kunci baris saja tidak
 * cukup: UPDATE cabut family memakai snapshot awal statement sehingga baris yang di-INSERT rotasi paralel lolos.
 * Trigger 0020 menjaga invarian yang sama di DB untuk jalur kode lain. Urutan kunci: family → baris sesi; >1 family
 * hanya lewat `lockUserFamilies` (terurut `family_id`).
 */
@Injectable()
export class AuthSessions {
  private readonly logger = new Logger('AuthSessions');

  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PlatformSettings) private readonly settings: PlatformSettings,
    @Inject(USER_STATUS_PORT) private readonly users: UserStatusPort,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(AccountAuth) private readonly accounts: AccountAuth,
  ) {}

  /** Family baru saat login PIN sukses, di transaksi login (`tx` konteks token perangkat). */
  async start(tx: Tx, ctx: TenantContext, userId: string, limits: Limits): Promise<IssuedSession> {
    const now = this.clock.now();
    return this.issue(tx, ctx, now, limits, {
      userId,
      deviceId: ctx.deviceId ?? null,
      kind: 'pos_pin',
      accountId: null,
      accountTokenVersion: null,
      familyId: uuidv7(),
      familyExpiresAt: new Date(now.getTime() + limits['auth.pos_session_max_hours'] * HOUR),
    });
  }

  /** CORE_IAM-005: family backoffice baru di transaksi `withTenant(forLogin)`; terikat akun + `token_version`. */
  async startBackoffice(
    tx: Tx,
    ctx: TenantContext,
    userId: string,
    account: { accountId: string; tokenVersion: number },
  ): Promise<IssuedSession> {
    const now = this.clock.now();
    const limits = await this.settings.ints(tx);
    const maxHours = limits['auth.backoffice_session_max_hours'];
    return this.issue(tx, ctx, now, limits, {
      userId,
      deviceId: null,
      kind: 'backoffice',
      accountId: account.accountId,
      accountTokenVersion: account.tokenVersion,
      familyId: uuidv7(),
      familyExpiresAt: new Date(now.getTime() + maxHours * HOUR),
    });
  }

  /**
   * CORE_IAM-006 (ganti sandi sukarela), di transaksi `withTenant` sesi: kunci SEMUA family `backoffice` user ini dalam
   * urutan global `family_id` (`lockUserFamilies`) → `change()` (`account_change_password`) → cabut semua family itu →
   * family baru dengan `tokenVersion` baru. `change()` → undefined (`STALE`) = tanpa perubahan sesi.
   */
  async replaceBackoffice(
    tx: Tx,
    ctx: TenantContext,
    userId: string,
    change: () => Promise<{ accountId: string; tokenVersion: number } | undefined>,
  ): Promise<IssuedSession | undefined> {
    const locked = await this.lockUserFamilies(tx, ctx.tenantId, userId);
    const account = await change();
    if (!account) return undefined;
    const now = this.clock.now();
    for (const f of locked) await this.revokeFamily(tx, ctx.tenantId, f, now);
    return this.startBackoffice(tx, ctx, userId, account);
  }

  /**
   * Kunci semua family `backoffice` hidup milik user, SELALU dalam urutan global `family_id` naik (aturan untuk setiap
   * jalur yang mengunci >1 family; saat ini hanya ganti sandi sukarela — jalur cabut-banyak berikutnya wajib memakai
   * fungsi ini). Kunci diambil di savepoint lalu daftar dibaca ulang (statement baru: melihat rotasi/login yang commit
   * sebelum kunci didapat). Muncul family yang belum dikunci (login paralel) → ROLLBACK TO SAVEPOINT (melepas kunci
   * advisory transaksi yang diambil di dalamnya) dan ulangi dengan daftar baru, sehingga kunci tidak pernah diambil
   * keluar urutan (tanpa 40P01 dengan pengunci-banyak lain). Family yang hilang (dicabut paralel) aman: kuncinya superset.
   */
  private async lockUserFamilies(tx: Tx, tenantId: string, userId: string): Promise<string[]> {
    const families = async (q: Tx) =>
      (
        await q
          .selectDistinct({ familyId: authSession.familyId })
          .from(authSession)
          .where(
            and(
              eq(authSession.tenantId, tenantId), // RLS sudah membatasi; eksplisit = pertahanan berlapis
              eq(authSession.userId, userId),
              eq(authSession.kind, 'backoffice'),
              ne(authSession.status, 'revoked'),
            ),
          )
          .orderBy(authSession.familyId)
      ).map((r) => r.familyId);
    let want = await families(tx);
    for (let attempt = 1; ; attempt++) {
      const held = new Set(want);
      const now = await tx
        .transaction(async (sp) => {
          for (const f of want) await this.lockFamily(sp, tenantId, f);
          const again = await families(sp);
          if (again.every((f) => held.has(f))) return again;
          if (attempt >= LOCK_ATTEMPTS)
            throw new Error('family backoffice user terus bertambah saat dikunci');
          throw new UnstableFamilies(again);
        })
        .catch((e: unknown) => {
          if (e instanceof UnstableFamilies) return e;
          throw e;
        });
      if (!(now instanceof UnstableFamilies)) return now;
      want = now.families;
    }
  }

  async refresh(ctx: TenantContext, refreshToken: string): Promise<RefreshResult> {
    return this.refreshWith(ctx, refreshToken, (s) => this.isPosDevice(s, ctx));
  }

  /**
   * Refresh backoffice: status akun (fungsi `sys_fn` autocommit, di luar `withTenant`) dibaca sebelum DAN sesudah
   * rotasi commit; akun `disabled` atau `token_version` berubah → family `revoked` + audit, 401. Baca ulang sesudah
   * commit menutup balapan "sandi diganti saat refresh berjalan" tanpa memegang 2 koneksi pool sekaligus.
   */
  async refreshBackoffice(p: BackofficePrincipal, refreshToken: string): Promise<RefreshResult> {
    const live = (st: AccountAuthState | undefined, version: number | null) =>
      st?.status === 'active' && st.tokenVersion === version;
    const before = await this.accounts.authState(p.accountId);
    const r = await this.refreshWith(
      p.ctx,
      refreshToken,
      (s) => this.isBackoffice(s, p),
      (s) => live(before, s.accountTokenVersion),
    );
    if (r.kind !== 'ok') return r;
    const after = await this.accounts.authState(p.accountId);
    if (live(after, before?.tokenVersion ?? null)) return r;
    const now = this.clock.now();
    await this.db.withTenant(p.ctx, (tx) =>
      this.revokeAudited(tx, p.tenantId, r, 'account_changed', now),
    );
    return { kind: 'revoked' };
  }

  /** Tombol Kunci / Keluar: seluruh family dicabut. Idempoten: token tak dikenal / pemilik lain / sudah dicabut → tanpa efek. */
  async logout(ctx: TenantContext, refreshToken: string): Promise<void> {
    await this.logoutWith(ctx, refreshToken, (s) => this.isPosDevice(s, ctx));
  }

  async logoutBackoffice(p: BackofficePrincipal, refreshToken: string): Promise<void> {
    await this.logoutWith(p.ctx, refreshToken, (s) => this.isBackoffice(s, p));
  }

  private isPosDevice(s: Session, ctx: TenantContext): boolean {
    return s.kind === 'pos_pin' && s.deviceId === ctx.deviceId;
  }

  private isBackoffice(s: Session, p: BackofficePrincipal): boolean {
    return s.kind === 'backoffice' && s.accountId === p.accountId && s.familyId === p.familyId;
  }

  private async refreshWith(
    ctx: TenantContext,
    refreshToken: string,
    owns: (s: Session) => boolean,
    accountOk: (s: Session) => boolean = () => true,
  ): Promise<RefreshResult> {
    const hash = hashRefreshToken(refreshToken);
    const now = this.clock.now();
    return this.db.withTenant(ctx, async (tx): Promise<RefreshResult> => {
      const limits = await this.settings.ints(tx);
      const s = await this.findLocked(tx, ctx.tenantId, hash, owns);
      const reject = (reason: string): RefreshResult => {
        this.logger.warn(`refresh ditolak: ${reason}${s ? ` (sesi ${s.id})` : ''}`);
        return { kind: 'invalid' };
      };
      if (!s) return reject('token tidak dikenal atau pemilik lain');
      if (s.status === 'revoked') return reject('family sudah dicabut');
      if (now >= s.familyExpiresAt) return reject('umur maksimum sesi lewat');
      if (s.status === 'active' && now >= s.expiresAt) return reject('masa diam lewat');

      const outlet = s.kind === 'backoffice' ? undefined : (ctx.outletId ?? '');
      const userOff = (await this.users.check(tx, s.userId, outlet)) === 'inactive';
      if (userOff || !accountOk(s)) {
        const why = userOff ? 'user_inactive' : 'account_changed';
        const n = await this.revokeAudited(tx, ctx.tenantId, s, why, now);
        return n === 0 ? reject('family dicabut permintaan paralel') : { kind: 'revoked' };
      }

      const ok = async () => ({
        kind: 'ok' as const,
        userId: s.userId,
        familyId: s.familyId,
        session: await this.issue(tx, ctx, now, limits, s),
      });
      // Rotasi: hanya satu pemenang per token `active`; yang kalah (UPDATE 0 baris) masuk jalur tenggang.
      if (s.status === 'active') {
        const [rotated] = await tx
          .update(authSession)
          .set({ status: 'rotated', rotatedAt: now, updatedAt: sql`now()` })
          .where(and(eq(authSession.id, s.id), eq(authSession.status, 'active')))
          .returning({ id: authSession.id });
        if (rotated) return ok();
      }
      // Tenggang sekali pakai: token `rotated` < N detik memberi pengganti paling banyak satu kali (grace 0 = mati).
      const graceFrom = new Date(now.getTime() - limits['auth.refresh_reuse_grace_seconds'] * 1000);
      const [graced] = await tx
        .update(authSession)
        .set({ graceUsed: true, updatedAt: sql`now()` })
        .where(
          and(
            eq(authSession.id, s.id),
            eq(authSession.status, 'rotated'),
            eq(authSession.graceUsed, false),
            gt(authSession.rotatedAt, graceFrom),
          ),
        )
        .returning({ id: authSession.id });
      if (graced) return ok();

      // Pakai ulang: seluruh family dicabut. 0 baris = sudah dicabut pemanggil paralel (audit cukup sekali).
      const n = await this.revokeFamily(tx, ctx.tenantId, s.familyId, now);
      if (n === 0) return reject('family dicabut permintaan paralel');
      await audit.record(tx, {
        action: 'auth.refresh_reuse',
        entityType: 'iam.user',
        entityId: s.userId,
        result: 'rejected',
        after: { familyId: s.familyId, sessionId: s.id, revokedSessions: n },
      });
      this.logger.warn(
        `pakai ulang refresh token: family ${s.familyId} dicabut (${String(n)} baris)`,
      );
      return { kind: 'reuse_detected' };
    });
  }

  private async logoutWith(
    ctx: TenantContext,
    refreshToken: string,
    owns: (s: Session) => boolean,
  ): Promise<void> {
    const hash = hashRefreshToken(refreshToken);
    const now = this.clock.now();
    await this.db.withTenant(ctx, async (tx) => {
      const s = await this.findLocked(tx, ctx.tenantId, hash, owns);
      if (s && s.status !== 'revoked') await this.revokeFamily(tx, ctx.tenantId, s.familyId, now);
    });
  }

  /** Token milik pemanggil saja (`owns`: perangkat, atau akun + family); tenant lain tidak terlihat (RLS). */
  private async find(
    tx: Tx,
    hash: string,
    owns: (s: Session) => boolean,
  ): Promise<Session | undefined> {
    const [s] = await tx.select().from(authSession).where(eq(authSession.refreshTokenHash, hash));
    if (!s) return undefined;
    if (!owns(s)) {
      this.logger.warn(`refresh token sesi ${s.id} dikirim pemilik lain (perangkat/akun/family)`);
      return undefined;
    }
    return s;
  }

  /**
   * `find` → kunci family (menunggu refresh/logout lain di family ini sampai commit) → baca ulang. Baca ulang adalah
   * statement baru (snapshot baru di READ COMMITTED), jadi status token mencerminkan pemegang kunci sebelumnya.
   */
  private async findLocked(
    tx: Tx,
    tenantId: string,
    hash: string,
    owns: (s: Session) => boolean,
  ): Promise<Session | undefined> {
    const first = await this.find(tx, hash, owns);
    if (!first) return undefined;
    await this.lockFamily(tx, tenantId, first.familyId);
    return this.find(tx, hash, owns);
  }

  /** Advisory lock transaksi per (tenant, family); reentrant, lepas saat commit/rollback. */
  private async lockFamily(tx: Tx, tenantId: string, familyId: string): Promise<void> {
    await tx.execute(
      sql`select iam.auth_session_family_lock(${tenantId}::uuid, ${familyId}::uuid)`,
    );
  }

  private async issue(
    tx: Tx,
    ctx: TenantContext,
    now: Date,
    limits: Limits,
    family: Family,
  ): Promise<IssuedSession> {
    const bo = family.kind === 'backoffice';
    const idle = limits[bo ? 'auth.backoffice_refresh_idle_hours' : 'auth.pos_refresh_idle_hours'];
    const expiresAt = new Date(now.getTime() + idle * HOUR);
    const end = new Date(Math.min(expiresAt.getTime(), family.familyExpiresAt.getTime()));
    // Backoffice: JWT bertanda tangan (tenant untuk refresh tanpa header `Device`); server menyimpan SHA-256-nya.
    const token =
      bo && family.accountId !== null
        ? await this.tokens.signBackofficeRefresh(
            {
              tid: ctx.tenantId,
              aid: family.accountId,
              sid: family.familyId,
              jti: randomBytes(32).toString('base64url'),
            },
            end,
          )
        : newRefreshToken().token;
    await tx.insert(authSession).values({
      tenantId: ctx.tenantId,
      userId: family.userId,
      deviceId: family.deviceId,
      kind: family.kind,
      accountId: family.accountId,
      accountTokenVersion: family.accountTokenVersion,
      familyId: family.familyId,
      refreshTokenHash: hashRefreshToken(token),
      expiresAt,
      familyExpiresAt: family.familyExpiresAt,
    });
    return { refreshToken: token, refreshExpiresAt: end };
  }

  /** Cabut family + audit `auth.session_revoked` (0 baris = sudah dicabut pemanggil paralel, tanpa audit). */
  private async revokeAudited(
    tx: Tx,
    tenantId: string,
    s: Pick<Session, 'userId' | 'familyId'>,
    reason: 'user_inactive' | 'account_changed',
    now: Date,
  ): Promise<number> {
    const n = await this.revokeFamily(tx, tenantId, s.familyId, now);
    if (n > 0)
      await audit.record(tx, {
        action: 'auth.session_revoked',
        entityType: 'iam.user',
        entityId: s.userId,
        after: { familyId: s.familyId, reason, revokedSessions: n },
      });
    return n;
  }

  /** Kunci family diambil di sini juga (reentrant) agar pemanggil baru tidak bisa lupa; trigger 0020 = pagar DB. */
  private async revokeFamily(
    tx: Tx,
    tenantId: string,
    familyId: string,
    now: Date,
  ): Promise<number> {
    await this.lockFamily(tx, tenantId, familyId);
    const rows = await tx
      .update(authSession)
      .set({ status: 'revoked', revokedAt: now, updatedAt: sql`now()` })
      .where(and(eq(authSession.familyId, familyId), ne(authSession.status, 'revoked')))
      .returning({ id: authSession.id });
    return rows.length;
  }
}
