import { Inject, Injectable, Logger } from '@nestjs/common';
import { PASSWORD_MAX_LENGTH, checkPassword, loadCommonPasswords } from '@seduhin/contracts';
import type { PasswordPolicyResponse, PasswordRejectReason } from '@seduhin/contracts';

import { AccountAuth } from '../../../platform/account/account-auth.js';
import type { AuthenticatedAccount } from '../../../platform/account/account-auth.js';
import { TokenService } from '../../../platform/auth/index.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { hashArgon2id, verifyArgon2id } from '../../../platform/crypto/argon2id.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { AuthSessions } from './auth-sessions.js';
import { BackofficeLogin } from './backoffice-login.js';
import type { BackofficeSessionOut, LoginCompletion, RequestMeta } from './backoffice-login.js';

/** `unauthenticated` = tiket/sesi tidak sah, terpakai, kedaluwarsa, atau usang (`STALE`) → 401 `UNAUTHENTICATED`. */
export type PasswordChangeResult =
  | LoginCompletion
  | { kind: 'policy'; reasons: PasswordRejectReason[]; changeTicket?: string }
  | { kind: 'login_failed' | 'unauthenticated' };

/**
 * CORE_IAM-006 (BP-01.S1/S5, BR-01-9): ganti kata sandi. Mode wajib: bukti = `changeTicket` (tiket tanpa `tid`) +
 * `currentPassword` yang cocok dengan hash tersimpan (QA-I006-02, `same_as_current` berbasis server), dikonsumsi dengan tiket pengganti (422 tidak memaksa login ulang; batas 5 mnt sejak login tidak diperpanjang). Mode
 * sukarela: Bearer backoffice + `currentPassword` diverifikasi seperti login (gagal dihitung ke kunci akun), lalu di
 * transaksi tenant sesi: kunci semua family backoffice user terurut → `account_change_password` → cabut → sesi baru.
 * Kebijakan = `checkPassword` kontrak (sama dengan FE). Sandi mentah & email tidak pernah dicatat log.
 */
@Injectable()
export class PasswordChange {
  private readonly logger = new Logger('PasswordChange');

  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(AccountAuth) private readonly accounts: AccountAuth,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(AuthSessions) private readonly sessions: AuthSessions,
    @Inject(BackofficeLogin) private readonly login: BackofficeLogin,
  ) {}

  async policy(): Promise<PasswordPolicyResponse> {
    return { minLength: await this.accounts.passwordMinLength(), maxLength: PASSWORD_MAX_LENGTH };
  }

  async forced(changeTicket: string, current: string, next: string): Promise<PasswordChangeResult> {
    const c = await this.tokens.verifyLoginTicket(changeTicket);
    if (!c || c.tid !== undefined) return { kind: 'unauthenticated' };
    // QA-I006-02: `currentPassword` wajib cocok dengan hash tersimpan (sebelum redeem). Salah → tiket dihanguskan tanpa
    // pengganti, 401 seragam; hitungan gagal/kunci tidak bertambah (bukti = tiket, bukan percobaan login).
    const stored = await this.accounts.forcedPasswordHash(c.jti, c.aid, c.tokenVersion);
    if (stored === undefined || !(await matches(stored, current))) {
      await this.accounts.redeemTicket(c.jti, c.aid, c.tokenVersion);
      const reason = stored === undefined ? 'bad_ticket' : 'bad_password';
      this.logger.warn(
        JSON.stringify({ event: 'auth.password_change_failed', accountId: c.aid, reason }),
      );
      return { kind: 'unauthenticated' };
    }
    const r = await this.accounts.redeemTicket(c.jti, c.aid, c.tokenVersion, true);
    if (!r) return { kind: 'unauthenticated' };
    const reasons = await this.check(next, r.email, r.account, current);
    if (reasons.length > 0) {
      const t =
        r.nextJti === undefined
          ? {}
          : { changeTicket: await this.login.ticket(r.account, r.nextJti) };
      return { kind: 'policy', reasons, ...t };
    }
    const changed = await this.accounts.changePassword(r.account, await hash(next));
    if (!changed) return { kind: 'unauthenticated' };
    return this.login.complete(changed.account, changed.ticketJti);
  }

  async voluntary(
    p: BackofficePrincipal,
    current: string,
    next: string,
    meta: RequestMeta,
  ): Promise<PasswordChangeResult> {
    const userId = p.userId;
    if (userId === undefined) return { kind: 'unauthenticated' };
    const state = await this.accounts.authState(p.accountId);
    if (state?.status !== 'active') return { kind: 'unauthenticated' };
    const auth = await this.login.authenticate(state.email, current, meta);
    if (auth?.account.accountId !== p.accountId) return { kind: 'login_failed' };
    const reasons = await this.check(next, state.email, auth.account, current);
    if (reasons.length > 0) return { kind: 'policy', reasons };
    const newHash = await hash(next);
    const session = await this.db.withTenant(p.ctx, (tx) =>
      this.sessions.replaceBackoffice(tx, p.ctx, userId, async () => {
        const changed = await this.accounts.changePassword(auth.account, newHash, tx);
        return changed?.account;
      }),
    );
    if (!session) return { kind: 'unauthenticated' };
    const accessToken = await this.tokens.signBackofficeAccess({
      sub: userId,
      tid: p.tenantId,
      aid: p.accountId,
    });
    const out: BackofficeSessionOut = { ...session, accessToken };
    return { kind: 'session', session: out };
  }

  /** Kata konteks: bagian lokal email + nama brand keanggotaan (`seduhin` ditambah `checkPassword`). */
  private async check(
    next: string,
    email: string,
    account: AuthenticatedAccount,
    current: string,
  ): Promise<PasswordRejectReason[]> {
    const identity = [email.split('@')[0] ?? '', ...account.memberships.map((m) => m.tenantName)];
    const [minLength, common] = await Promise.all([
      this.accounts.passwordMinLength(),
      loadCommonPasswords(),
    ]);
    return checkPassword(next, { minLength, identity, current, common }).reasons;
  }
}

/** Hash argon2id atas bentuk NFC (login memverifikasi bentuk NFC juga). */
const hash = (pw: string) => hashArgon2id(pw.normalize('NFC'));

/** Verifikasi argon2id atas NFC seperti login; hash rusak/format asing = salah (bukan 500). */
const matches = (stored: string, pw: string) =>
  verifyArgon2id(stored, pw.normalize('NFC')).catch(() => false);
