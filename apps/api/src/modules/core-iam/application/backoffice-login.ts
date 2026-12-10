import { createHmac, randomBytes, randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import { AccountAuth } from '../../../platform/account/account-auth.js';
import type {
  AuthenticatedAccount,
  LoginFailReason,
  RecordResult,
} from '../../../platform/account/account-auth.js';
import { audit } from '../../../platform/audit/index.js';
import { TokenService, forLogin } from '../../../platform/auth/index.js';
import { API_CONFIG } from '../../../platform/config/api-config.js';
import type { ApiConfig } from '../../../platform/config/api-config.js';
import { hashArgon2id, verifyArgon2id } from '../../../platform/crypto/argon2id.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { user } from '../infra/schema.js';
import { AuthSessions } from './auth-sessions.js';
import type { IssuedSession } from './auth-sessions.js';

export interface BackofficeSessionOut extends IssuedSession {
  accessToken: string;
}
export type BackofficeLoginResult =
  | { kind: 'session'; session: BackofficeSessionOut }
  | { kind: 'select_tenant'; tenants: { tenantId: string; name: string; loginTicket: string }[] }
  | { kind: 'password_change_required'; changeTicket: string }
  | { kind: 'no_active_membership' }
  | { kind: 'failed' };
export type LoginCompletion = Extract<
  BackofficeLoginResult,
  { kind: 'session' | 'select_tenant' | 'no_active_membership' }
>;
export type SelectTenantResult =
  { kind: 'session'; session: BackofficeSessionOut } | { kind: 'invalid_ticket' | 'not_a_member' };
export interface RequestMeta {
  ip: string;
  requestId: string;
}

/**
 * Login backoffice (CORE_IAM-005, ADR-002 Adendum 3 butir 4–8). Urutan: lookup (hitungan pesimis) → argon2id (hash
 * tiruan bila tanpa hash: waktu setara) → record (akun dari challenge DB) → 0/1/>1 keanggotaan. Semua gagal = satu
 * hasil `failed` (respons seragam); alasan + IP + HMAC email hanya di log `auth.login_failed`.
 */
@Injectable()
export class BackofficeLogin {
  private readonly logger = new Logger('BackofficeLogin');
  /** Hash tiruan dibuat saat start (parameter sama dengan hash asli), bukan saat gagal pertama. */
  private readonly dummyHash = hashArgon2id(randomBytes(24).toString('base64url'));

  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(AccountAuth) private readonly accounts: AccountAuth,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(AuthSessions) private readonly sessions: AuthSessions,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  async login(email: string, password: string, meta: RequestMeta): Promise<BackofficeLoginResult> {
    const r = await this.authenticate(email, password, meta);
    if (!r) return { kind: 'failed' };
    if (r.mustChangePassword) {
      return {
        kind: 'password_change_required',
        changeTicket: await this.ticket(r.account, r.ticketJti),
      };
    }
    return this.complete(r.account, r.ticketJti);
  }

  /**
   * lookup (hitungan pesimis) → argon2id → record; `undefined` = gagal (alasan + HMAC email di log). Dipakai login dan
   * verifikasi `currentPassword` ganti sandi sukarela (CORE_IAM-006), jadi gagal ikut dihitung ke kunci akun.
   */
  async authenticate(
    email: string,
    password: string,
    meta: RequestMeta,
  ): Promise<Extract<RecordResult, { ok: true }> | undefined> {
    const pw = password.normalize('NFC');
    const l = await this.accounts.lookup(email);
    if (!l.ok) {
      // Jumlah panggilan DB setara jalur sandi salah (lookup + argon2id + record): challenge acak → `bad_challenge`.
      await this.accounts.record(randomUUID(), await verify(await this.dummyHash, pw));
      this.fail(email, l.reason, meta);
      return undefined;
    }
    const r = await this.accounts.record(l.challengeId, await verify(l.passwordHash, pw));
    if (r.ok) return r;
    this.fail(email, r.reason, meta);
    return undefined;
  }

  /** Akun terbukti tanpa sandi wajib diganti: 0/1/>1 keanggotaan → tanpa keanggotaan / sesi / pilih brand. */
  async complete(account: AuthenticatedAccount, ticketJti?: string): Promise<LoginCompletion> {
    const [only, ...rest] = account.memberships;
    if (!only) return { kind: 'no_active_membership' };
    if (rest.length === 0) {
      const session = await this.issue(account, only.tenantId);
      return session ? { kind: 'session', session } : { kind: 'no_active_membership' };
    }
    // Satu tiket per brand, satu `jti` sekali pakai bersama: tenant dipilih lewat tiket bertanda tangan, bukan body.
    const tenants = await Promise.all(
      account.memberships.map(async (m) => ({
        tenantId: m.tenantId,
        name: m.tenantName,
        loginTicket: await this.ticket(account, ticketJti, m.tenantId),
      })),
    );
    return { kind: 'select_tenant', tenants };
  }

  /** Tiket login bertanda tangan atas grant `jti` dari DB; tanpa `tid` = tiket ganti sandi (CORE_IAM-006). */
  ticket(account: AuthenticatedAccount, jti: string | undefined, tid?: string): Promise<string> {
    // 0025/0029 menerbitkan tiket tepat saat must_change_password atau >1 keanggotaan; tanpa tiket = invarian rusak.
    if (jti === undefined) throw new Error('AccountAuth: ticketJti tidak ada');
    return this.tokens.signLoginTicket({
      aid: account.accountId,
      tokenVersion: account.tokenVersion,
      jti,
      ...(tid === undefined ? {} : { tid }),
    });
  }

  /** Tiket terkonsumsi walau hasilnya 403 (keanggotaan dicabut / staf nonaktif sejak login). */
  async selectTenant(loginTicket: string): Promise<SelectTenantResult> {
    const c = await this.tokens.verifyLoginTicket(loginTicket);
    if (c?.tid === undefined) return { kind: 'invalid_ticket' };
    const r = await this.accounts.redeemTicket(c.jti, c.aid, c.tokenVersion);
    if (!r) return { kind: 'invalid_ticket' };
    const session = await this.issue(r.account, c.tid);
    return session ? { kind: 'session', session } : { kind: 'not_a_member' };
  }

  /** `withTenant(forLogin)`: user keanggotaan harus `active`, tulis sesi + audit `auth.backoffice_login`. */
  private async issue(
    account: AuthenticatedAccount,
    tenantId: string,
  ): Promise<BackofficeSessionOut | undefined> {
    const login = forLogin(account, tenantId);
    if (!login) return undefined;
    const { ctx, userId } = login;
    const session = await this.db.withTenant(ctx, async (tx) => {
      const [u] = await tx.select({ status: user.status }).from(user).where(eq(user.id, userId));
      if (u?.status !== 'active') return undefined;
      const s = await this.sessions.startBackoffice(tx, ctx, userId, account);
      await audit.record(tx, {
        action: 'auth.backoffice_login',
        entityType: 'iam.user',
        entityId: userId,
        after: { accountId: account.accountId },
      });
      return s;
    });
    if (!session) return undefined;
    const accessToken = await this.tokens.signBackofficeAccess({
      sub: userId,
      tid: tenantId,
      aid: account.accountId,
    });
    return { ...session, accessToken };
  }

  private fail(email: string, reason: LoginFailReason, meta: RequestMeta): void {
    const emailHmac = createHmac('sha256', this.config.loginLogHmacKey).update(email).digest('hex');
    this.logger.warn(JSON.stringify({ event: 'auth.login_failed', ...meta, emailHmac, reason }));
  }
}

/** argon2id; hash rusak/format asing = salah (bukan 500). */
async function verify(hash: string, password: string): Promise<boolean> {
  try {
    return await verifyArgon2id(hash, password);
  } catch {
    return false;
  }
}
