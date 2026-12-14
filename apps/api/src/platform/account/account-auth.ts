import { sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Db, Tx } from '../tenancy/with-tenant.js';

declare const accountBrand: unique symbol;

export interface AccountMembership {
  readonly tenantId: string;
  readonly userId: string;
  readonly tenantName: string;
  readonly tenantStatus: 'trial' | 'active' | 'suspended' | 'closed';
}

/**
 * Akun yang dibuktikan DB (ADR-002 Adendum 3 butir 4): hanya dibuat parser di file ini atas keluaran
 * `account_login_record(challenge, true)` atau `account_ticket_redeem`. Brand tipe + registri runtime menolak literal/cast.
 */
export interface AuthenticatedAccount {
  readonly accountId: string;
  readonly tokenVersion: number;
  readonly memberships: readonly AccountMembership[];
  readonly [accountBrand]: true;
}

const proven = new WeakSet<object>();

export function isAuthenticatedAccount(x: unknown): x is AuthenticatedAccount {
  return typeof x === 'object' && x !== null && proven.has(x);
}

const Memberships = z.array(
  z.object({
    tenantId: z.uuid(),
    userId: z.uuid(),
    tenantName: z.string(),
    tenantStatus: z.enum(['trial', 'active', 'suspended', 'closed']),
  }),
);
const Fail = z.object({ ok: z.literal(false), reason: z.string().optional() });
const LookupSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), challengeId: z.uuid(), passwordHash: z.string().min(1) }),
  Fail,
]);
const RecordSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    accountId: z.uuid(),
    mustChangePassword: z.boolean(),
    tokenVersion: z.int().positive(),
    memberships: Memberships,
    ticketJti: z.uuid().optional(),
  }),
  Fail,
]);
const RedeemSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    accountId: z.uuid(),
    tokenVersion: z.int().positive(),
    email: z.string(),
    memberships: Memberships,
    nextJti: z.uuid().optional(),
  }),
  Fail,
]);
const StateSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    status: z.enum(['active', 'disabled']),
    tokenVersion: z.int().positive(),
    email: z.string(),
  }),
  Fail,
]);

const ForcedHashSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), passwordHash: z.string().min(1) }),
  z.object({ ok: z.literal(false) }),
]);

const ChangeSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    accountId: z.uuid(),
    tokenVersion: z.int().positive(),
    memberships: Memberships,
    ticketJti: z.uuid().optional(),
  }),
  z.object({ ok: z.literal(false), code: z.literal('STALE') }),
]);

/** Alasan gagal internal (hanya log aplikasi, tidak pernah ke klien). */
export type LoginFailReason = 'unknown' | 'disabled' | 'locked' | 'bad_password' | 'bad_challenge';

export type LookupResult =
  { ok: true; challengeId: string; passwordHash: string } | { ok: false; reason: LoginFailReason };
export type RecordResult =
  | { ok: true; account: AuthenticatedAccount; mustChangePassword: boolean; ticketJti?: string }
  | { ok: false; reason: LoginFailReason };
export interface RedeemedTicket {
  account: AuthenticatedAccount;
  email: string;
  nextJti?: string;
}
/** Sandi berganti: bukti akun baru (`tokenVersion` naik); `ticketJti` = tiket pilih brand (mode wajib, >1 keanggotaan). */
export interface ChangedPassword {
  account: AuthenticatedAccount;
  ticketJti?: string;
}
export interface AccountAuthState {
  status: 'active' | 'disabled';
  tokenVersion: number;
  email: string;
}

const REASONS = new Set<string>(['unknown', 'disabled', 'locked', 'bad_password', 'bad_challenge']);
const reasonOf = (r: string | undefined, fallback: LoginFailReason): LoginFailReason =>
  r !== undefined && REASONS.has(r) ? (r as LoginFailReason) : fallback;

function prove(
  accountId: string,
  tokenVersion: number,
  memberships: AccountMembership[],
): AuthenticatedAccount {
  const account = Object.freeze({
    accountId,
    tokenVersion,
    memberships: Object.freeze(memberships.map((m) => Object.freeze({ ...m }))),
  }) as AuthenticatedAccount;
  proven.add(account);
  return account;
}

/**
 * Pintu tunggal ke fungsi `sys_fn` login akun (CORE_IAM-005, ADR-002 Adendum 3 butir 5–9). Setiap metode = SATU
 * statement autocommit di pool `app` tanpa konteks tenant (fungsi menolak dipanggil di dalam `withTenant`), jadi hitungan
 * gagal, kunci, dan audit sentinel ter-commit walau langkah sesudahnya gagal. Keluaran tak dikenal = galat teknis.
 */
export class AccountAuth {
  constructor(private readonly db: Db) {}

  private async call(query: ReturnType<typeof sql>, tx?: Tx): Promise<unknown> {
    const { rows } = await (tx ?? this.db).execute<{ r: unknown }>(query);
    return rows[0]?.r;
  }

  async lookup(email: string): Promise<LookupResult> {
    const r = LookupSchema.parse(
      await this.call(sql`select platform.account_login_lookup(${email}) as r`),
    );
    return r.ok ? r : { ok: false, reason: reasonOf(r.reason, 'unknown') };
  }

  async record(challengeId: string, success: boolean): Promise<RecordResult> {
    const r = RecordSchema.parse(
      await this.call(
        sql`select platform.account_login_record(${challengeId}::uuid, ${success}) as r`,
      ),
    );
    if (!r.ok) return { ok: false, reason: reasonOf(r.reason, 'bad_challenge') };
    return {
      ok: true,
      account: prove(r.accountId, r.tokenVersion, r.memberships),
      mustChangePassword: r.mustChangePassword,
      ...(r.ticketJti === undefined ? {} : { ticketJti: r.ticketJti }),
    };
  }

  /** Tiket sekali pakai; `next` = terbitkan tiket pengganti (mewarisi `expires_at`), hanya untuk langkah yang boleh diulang. */
  async redeemTicket(
    jti: string,
    accountId: string,
    tokenVersion: number,
    next = false,
  ): Promise<RedeemedTicket | undefined> {
    const r = RedeemSchema.parse(
      await this.call(
        sql`select platform.account_ticket_redeem(${jti}::uuid, ${accountId}::uuid, ${tokenVersion}::int, ${next}) as r`,
      ),
    );
    if (!r.ok) return undefined;
    return {
      account: prove(r.accountId, r.tokenVersion, r.memberships),
      email: r.email,
      ...(r.nextJti === undefined ? {} : { nextJti: r.nextJti }),
    };
  }

  /**
   * CORE_IAM-006 (QA-I006-02): hash tersimpan untuk memverifikasi `currentPassword` mode wajib, hanya atas tiket ganti sandi
   * yang belum dikonsumsi (akun active + `must_change_password` + versi sama). Tidak menyentuh hitungan gagal/kunci.
   */
  async forcedPasswordHash(
    jti: string,
    accountId: string,
    tokenVersion: number,
  ): Promise<string | undefined> {
    const r = ForcedHashSchema.parse(
      await this.call(
        sql`select platform.account_forced_password_hash(${jti}::uuid, ${accountId}::uuid, ${tokenVersion}::int) as r`,
      ),
    );
    return r.ok ? r.passwordHash : undefined;
  }

  /** Hanya untuk `aid` dari token backoffice yang sudah diverifikasi (refresh, `/bo/me`). */
  async authState(accountId: string): Promise<AccountAuthState | undefined> {
    const r = StateSchema.parse(
      await this.call(sql`select platform.account_auth_state(${accountId}::uuid) as r`),
    );
    return r.ok ? { status: r.status, tokenVersion: r.tokenVersion, email: r.email } : undefined;
  }

  /** Setelan `auth.password_min_length` (15–64, di luar rentang → 15); boleh di dalam/luar konteks tenant. */
  async passwordMinLength(): Promise<number> {
    return z
      .int()
      .min(15)
      .max(64)
      .parse(await this.call(sql`select platform.account_password_min_length() as r`));
  }

  /**
   * CORE_IAM-006: `account_change_password` atas akun terbukti (tiket / verifikasi sandi), bersyarat `tokenVersion`-nya.
   * Tanpa `tx` = mode wajib (autocommit, tanpa konteks tenant); dengan `tx` = mode sukarela di transaksi `withTenant` sesi.
   * `undefined` = `STALE` (tiket/sesi usang) → 401. Hash wajib argon2id (dibuat API), sandi mentah tidak pernah ke sini.
   */
  async changePassword(
    account: AuthenticatedAccount,
    newHash: string,
    tx?: Tx,
  ): Promise<ChangedPassword | undefined> {
    if (!isAuthenticatedAccount(account)) throw new Error('akun tidak terbukti');
    const r = ChangeSchema.parse(
      await this.call(
        sql`select platform.account_change_password(${account.accountId}::uuid, ${account.tokenVersion}::int, ${newHash}) as r`,
        tx,
      ),
    );
    if (!r.ok) return undefined;
    return {
      account: prove(r.accountId, r.tokenVersion, r.memberships),
      ...(r.ticketJti === undefined ? {} : { ticketJti: r.ticketJti }),
    };
  }
}
