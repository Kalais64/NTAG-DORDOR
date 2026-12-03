import { sql } from 'drizzle-orm';
import { boolean, check, text, unique, uuid } from 'drizzle-orm/pg-core';

import { idColumn, tenantIdColumn, timestamps } from '../db/columns.js';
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
    ...timestamps(),
  },
  (t) => [
    unique('account_email_uq').on(t.email),
    check('account_email_lower_ck', sql`${t.email} = lower(${t.email})`),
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
