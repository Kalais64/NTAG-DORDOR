import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, text, unique, uuid } from 'drizzle-orm/pg-core';

import { at, idColumn, tenantIdColumn, timestamps } from '../db/columns.js';
import { platformSchema, tenant } from '../tenancy/schema.js';

// ERD §3–4 platform. Role `app` tanpa hak apa pun di `account`; akses lewat fungsi SECURITY DEFINER (ADR-002).
export const accountStatus = platformSchema.enum('account_status', ['active', 'disabled']);

/** Identitas login global (allowlist tanpa `tenant_id`). Email disimpan huruf kecil, unik global. */
export const account = platformSchema.table(
  'account',
  {
    id: idColumn(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    status: accountStatus('status').notNull().default('active'),
    // CORE_IAM-005: hitungan gagal pesimis + kunci (ADR-002 Adendum 3 butir 5b); `token_version` naik saat ganti/reset sandi.
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    loginLockedUntil: at('login_locked_until'),
    tokenVersion: integer('token_version').notNull().default(1),
    passwordChangedAt: at('password_changed_at'),
    ...timestamps(),
  },
  (t) => [
    unique('account_email_uq').on(t.email),
    check('account_email_lower_ck', sql`${t.email} = lower(${t.email})`),
    check('account_failed_login_count_ck', sql`${t.failedLoginCount} >= 0`),
    check('account_token_version_ck', sql`${t.tokenVersion} >= 1`),
  ],
);

export const accountLoginGrantKind = platformSchema.enum('account_login_grant_kind', [
  'challenge',
  'ticket',
]);

/**
 * Bukti langkah login sekali pakai (CORE_IAM-005, ADR-002 Adendum 3 butir 5): `challenge` 60 dtk, `ticket` 5 mnt sejak
 * login. Tanpa `tenant_id` (allowlist K11); `app` tanpa GRANT, ditulis/dikonsumsi hanya fungsi `sys_fn` (0025).
 * `id` acak (`gen_random_uuid()` di fungsi), bukan UUIDv7: tidak boleh bisa ditebak.
 */
export const accountLoginGrant = platformSchema.table(
  'account_login_grant',
  {
    id: uuid('id').primaryKey(),
    kind: accountLoginGrantKind('kind').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => account.id),
    expiresAt: at('expires_at').notNull(),
    consumedAt: at('consumed_at'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('account_login_grant_account_idx').on(t.accountId),
    index('account_login_grant_expires_idx').on(t.expiresAt),
  ],
);

export const membershipStatus = platformSchema.enum('membership_status', [
  'invited',
  'active',
  'revoked',
]);

/** Keanggotaan akun di tenant; `user_id` = `iam.user` tenant itu (lintas modul: ID saja, tanpa FK). */
export const userTenantMembership = platformSchema.table(
  'user_tenant_membership',
  {
    id: idColumn(),
    tenantId: tenantIdColumn().references(() => tenant.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => account.id),
    userId: uuid('user_id').notNull(),
    status: membershipStatus('status').notNull().default('invited'),
    ...timestamps(),
  },
  (t) => [unique('user_tenant_membership_uq').on(t.accountId, t.tenantId)],
);
