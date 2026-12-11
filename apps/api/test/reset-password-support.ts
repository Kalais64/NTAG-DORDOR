// Harness test CORE_IAM-008: CLI `account:reset-password` lewat pool `app` asli (resolver autocommit + withTenant(forOperator))
// di atas harness HTTP CORE_IAM-006 (login/refresh backoffice nyata). Sandi dibangun saat runtime.
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';

import { runCli } from '../src/cli.js';
import { hashArgon2id } from '../src/platform/crypto/argon2id.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { cliDeps } from './outlet-support.js';
import { phrase, provision } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';
import type { CliRun } from './provisioning-support.js';

export const OWNER = 'baru@contoh.id';

/** `account:reset-password` dengan stdout/stderr tertangkap; `ack` = `--multi-tenant-ack`. */
export async function reset(
  x: PwHarness,
  tenantCode: string,
  email: string,
  { note = 'lupa sandi', ack = false }: { note?: string; ack?: boolean } = {},
): Promise<CliRun> {
  const out: string[] = [];
  const err: string[] = [];
  const argv = [
    'account:reset-password',
    '--tenant-code',
    tenantCode,
    '--email',
    email,
    '--note',
    note,
    ...(ack ? ['--multi-tenant-ack'] : []),
  ];
  const exit = await runCli(argv, cliDeps(x.h), {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return {
    exit,
    stdout: out.join('\n'),
    stderr: err.join('\n'),
    result: out[0] ? (JSON.parse(out[0]) as Record<string, unknown>) : undefined,
  };
}

/** Tenant KOPC (provisioning CLI) dengan Owner `OWNER`; sandi Owner diganti ke frasa diketahui tanpa wajib ganti. */
export async function kopc(x: PwHarness): Promise<{ tenantId: string; userId: string }> {
  const { tenantId } = await provision(x, 'KOPC', OWNER, 'Kopi C');
  const { rows } = await x.admin.query<{ u: string }>(
    `select m.user_id as u from platform.user_tenant_membership m join platform.account a on a.id = m.account_id
      where a.email = $1 and m.tenant_id = $2`,
    [OWNER, tenantId],
  );
  return { tenantId, userId: rows[0]?.u ?? '' };
}

/** Pasang sandi diketahui (tanpa wajib ganti) untuk akun `email`; mengembalikan sandinya. */
export async function knownPassword(x: PwHarness, email: string): Promise<string> {
  const pw = phrase();
  await x.admin.query(
    `update platform.account set password_hash = $2, must_change_password = false where email = $1`,
    [email, await hashArgon2id(pw)],
  );
  return pw;
}

/** Baris audit `account.password_reset` tenant (admin), urut waktu. */
export async function resetAudits(x: PwHarness, tenantId: string) {
  const { rows } = await x.admin.query<{
    result: string;
    actor_label: string;
    entity_id: string;
    reason: string;
    after: Record<string, unknown>;
  }>(
    `select result::text, actor_label, entity_id, reason, after from platform.audit_log
      where tenant_id = $1 and action = 'account.password_reset' order by occurred_at, id`,
    [tenantId],
  );
  return rows;
}

/** Jumlah audit reset yang terlihat `app` di konteks tenant (RLS). */
export async function visibleResetAudits(x: PwHarness, tenantId: string): Promise<number> {
  const r = await x.h.tenantDb.withTenant(forSeed(tenantId), (tx) =>
    tx.execute<{ n: number }>(
      sql`select count(*)::int as n from platform.audit_log where action = 'account.password_reset'`,
    ),
  );
  return r.rows[0]?.n ?? -1;
}

/** Status sesi backoffice user di tenant (admin). */
export async function sessionStatuses(x: PwHarness, tenantId: string, userId: string) {
  const { rows } = await x.admin.query<{ status: string }>(
    `select status::text from iam.auth_session where tenant_id = $1 and user_id = $2 and kind = 'backoffice'`,
    [tenantId, userId],
  );
  return rows.map((r) => r.status);
}

export async function setResetLimit(x: PwHarness, value: unknown): Promise<void> {
  await x.admin.query(
    `update platform.platform_setting set value = $1::jsonb where key = 'cli.password_reset_max_per_hour'`,
    [JSON.stringify(value)],
  );
}

/** Hasil sukses: sandi sementara dari stdout. */
export function tempOf(run: CliRun): string {
  expect(run.exit).toBe(0);
  const t = run.result?.tempPassword;
  if (typeof t !== 'string') throw new Error(`tanpa sandi sementara: ${run.stdout} ${run.stderr}`);
  return t;
}
