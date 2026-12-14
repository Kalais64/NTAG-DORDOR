// Pagar sumber TenantContext (CLAUDE.md, ARCHITECTURE §4): forSeed hanya dari src/seed & test; pembuat konteks
// (mintTenantContext) hanya dari sumber sah yang terdaftar di sini. Menambah sumber = ubah daftar + review.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../', import.meta.url));
/** Komentar boleh menyebut nama fungsi; yang dicek hanya kode. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}
const isTest = (f: string) => /\.(test|spec)\.ts$/.test(f);
const prodFiles = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts') && !isTest(f))
  .map((f) => ({
    path: f.replaceAll('\\', '/'),
    text: stripComments(readFileSync(SRC + f, 'utf8')),
  }));

/**
 * Sumber konteks sah: AuthGuard (token, CORE_IAM-001), forProvisioning (PLATFORM-004, ADR-002 Adendum 1 §4),
 * payload job (forJob, PLATFORM-007), forOperator (CORE_IAM-004, Adendum 2).
 */
const MINT_ALLOWED = [
  'platform/tenancy/tenant-context.ts',
  'platform/tenancy/for-seed.ts',
  'platform/provisioning/for-provisioning.ts',
  'platform/provisioning/for-operator.ts',
  'platform/auth/auth.guard.ts',
  'platform/jobs/for-job.ts',
  // CORE_IAM-005 (ADR-002 Adendum 3 butir 4): akun terbukti DB + pilihan tenant di antara keanggotaannya.
  'platform/auth/for-login.ts',
];

describe('sumber TenantContext', () => {
  it('menemukan file sumber (cegah lulus kosong)', () => {
    expect(prodFiles.map((f) => f.path)).toContain('platform/tenancy/with-tenant.ts');
  });

  it('forSeed hanya diimpor src/seed/** (dan test)', () => {
    const offenders = prodFiles
      .filter(
        (f) => /from\s+['"][^'"]*for-seed(\.js)?['"]/.test(f.text) || /\bforSeed\s*\(/.test(f.text),
      )
      .map((f) => f.path)
      .filter((p) => !p.startsWith('seed/') && p !== 'platform/tenancy/for-seed.ts');
    expect(offenders).toEqual([]);
  });

  it('forProvisioning hanya dipanggil platform/provisioning/provision-tenant.ts (ADR-002 Adendum 1 §4)', () => {
    const callers = prodFiles
      .filter((f) => /\bforProvisioning\s*\(/.test(f.text))
      .map((f) => f.path);
    // Cegah lulus kosong: pemanggil sah benar-benar ada.
    expect(callers).toContain('platform/provisioning/provision-tenant.ts');
    const offenders = callers.filter(
      (p) =>
        p !== 'platform/provisioning/provision-tenant.ts' &&
        p !== 'platform/provisioning/for-provisioning.ts',
    );
    expect(offenders).toEqual([]);
  });

  it('forJob hanya dipanggil pembungkus worker platform/jobs/run-job.ts (PLATFORM-007)', () => {
    const callers = prodFiles.filter((f) => /\bforJob\s*\(/.test(f.text)).map((f) => f.path);
    expect(callers).toContain('platform/jobs/run-job.ts'); // cegah lulus kosong
    expect(
      callers.filter((p) => p !== 'platform/jobs/run-job.ts' && p !== 'platform/jobs/for-job.ts'),
    ).toEqual([]);
  });

  it('forOperator hanya dipanggil platform/provisioning/** (CORE_IAM-004, Adendum 2)', () => {
    const callers = prodFiles.filter((f) => /\bforOperator\s*\(/.test(f.text)).map((f) => f.path);
    expect(callers).toContain('platform/provisioning/create-outlet.ts'); // cegah lulus kosong
    expect(callers.filter((p) => !p.startsWith('platform/provisioning/'))).toEqual([]);
  });

  it('resolver kode tenant (resolve_tenant_code / TenantCodeResolver) hanya dari platform/provisioning/** + akar CLI (Adendum 2 butir 5)', () => {
    const RESOLVER = /resolve_tenant_code|\bTenantCodeResolver\b/;
    const users = prodFiles.filter((f) => RESOLVER.test(f.text)).map((f) => f.path);
    expect(users).toContain('platform/provisioning/resolve-tenant-code.ts'); // cegah lulus kosong
    // cli.ts hanya menyusun dependensi (akar komposisi); pemanggilan fungsi SQL hanya di resolve-tenant-code.ts.
    expect(users.filter((p) => !p.startsWith('platform/provisioning/') && p !== 'cli.ts')).toEqual(
      [],
    );
    const sqlCallers = prodFiles
      .filter((f) => f.text.includes('resolve_tenant_code'))
      .map((f) => f.path);
    expect(sqlCallers).toEqual(['platform/provisioning/resolve-tenant-code.ts']);
  });

  it('mintTenantContext hanya dipakai sumber sah', () => {
    const offenders = prodFiles
      .filter((f) => f.text.includes('mintTenantContext'))
      .map((f) => f.path)
      .filter((p) => !MINT_ALLOWED.includes(p));
    expect(offenders).toEqual([]);
  });
});

// QA-E3-01 (drill E3, keputusan supervisor): akses DB tenant hanya lewat TenantDb.withTenant. Driver/pool dan
// pengubah konteks sesi (set_config, SET ROLE/search_path, GUC app.*) hanya di platform/** (+ akar komposisi CLI).
const DRIVER_ALLOWED = (p: string) =>
  p.startsWith('platform/') || p === 'cli.ts' || p === 'seed/e1-cli.ts';
const DRIVER =
  /from\s+['"](pg|pg-pool|postgres|drizzle-orm\/(node-postgres|postgres-js))['"]|\bnew\s+(pg\.)?(Pool|Client)\s*\(/;
const SESSION_STATE =
  /\bset_config\b|\bsearch_path\b|\b(re)?set\s+(local\s+|session\s+)?(role|session\s+authorization)\b/i;
const TENANT_GUC = /\bapp\.(tenant|outlet|user|device)_id\b/;

describe('akses DB hanya lewat TenantDb (QA-E3-01)', () => {
  const offenders = (re: RegExp, allowed: (p: string) => boolean) =>
    prodFiles.filter((f) => re.test(f.text) && !allowed(f.path)).map((f) => f.path);

  it('PG_POOL hanya di platform/platform.module.ts dan tidak di-exports Nest', () => {
    expect(offenders(/\bPG_POOL\b/, (p) => p === 'platform/platform.module.ts')).toEqual([]);
    const platform = prodFiles.find((f) => f.path === 'platform/platform.module.ts')?.text ?? '';
    expect(platform).toMatch(/exports\s*:\s*\[[^\]]*\bTenantDb\b/); // cegah lulus kosong
    expect(platform).not.toMatch(/exports\s*:\s*\[[^\]]*\bPG_POOL\b/);
  });

  it('driver/pool Postgres hanya di platform/** dan akar komposisi CLI', () => {
    expect(prodFiles.some((f) => DRIVER.test(f.text))).toBe(true); // cegah lulus kosong
    expect(offenders(DRIVER, DRIVER_ALLOWED)).toEqual([]);
  });

  it('set_config / SET ROLE / search_path hanya di platform/**; GUC app.* hanya di with-tenant.ts', () => {
    expect(offenders(TENANT_GUC, () => false)).toEqual(['platform/tenancy/with-tenant.ts']);
    expect(offenders(SESSION_STATE, (p) => p.startsWith('platform/'))).toEqual([]);
  });
});

// CORE_IAM-005 (ADR-002 Adendum 3 butir 4, 9): fungsi login akun dan bukti `AuthenticatedAccount` hanya di platform/account/.
describe('login akun backoffice (CORE_IAM-005)', () => {
  it('fungsi SQL account_* hanya dipanggil dari platform/account/', () => {
    const callers = prodFiles
      .filter((f) =>
        /\baccount_(login_lookup|login_record|ticket_redeem|auth_state|change_password|password_min_length)\b/.test(
          f.text,
        ),
      )
      .map((f) => f.path);
    expect(callers).toContain('platform/account/account-auth.ts'); // cegah lulus kosong
    expect(callers.filter((p) => !p.startsWith('platform/account/'))).toEqual([]);
  });

  it('konstruktor AuthenticatedAccount (registri `proven`) hanya di platform/account/account-auth.ts', () => {
    const makers = prodFiles
      .filter((f) => /\bproven\.add\s*\(|as\s+AuthenticatedAccount\b/.test(f.text))
      .map((f) => f.path);
    expect(makers).toEqual(['platform/account/account-auth.ts']);
  });

  it('forLogin hanya dipanggil use case login/select-tenant (core-iam/application/backoffice-login.ts)', () => {
    const callers = prodFiles.filter((f) => /\bforLogin\s*\(/.test(f.text)).map((f) => f.path);
    expect(callers).toContain('modules/core-iam/application/backoffice-login.ts'); // cegah lulus kosong
    expect(
      callers.filter(
        (p) =>
          p !== 'modules/core-iam/application/backoffice-login.ts' &&
          p !== 'platform/auth/for-login.ts',
      ),
    ).toEqual([]);
  });
});

// CORE_IAM-008 (ADR-002 Adendum 2): reset sandi oleh operator hanya lewat use case CLI di platform/provisioning/.
describe('reset kata sandi operator (CORE_IAM-008)', () => {
  it('fungsi SQL account_reset_password hanya dipanggil platform/provisioning/reset-password.ts', () => {
    const callers = prodFiles
      .filter((f) => /\baccount_reset_password\b/.test(f.text))
      .map((f) => f.path);
    expect(callers).toEqual(['platform/provisioning/reset-password.ts']);
  });

  it('use case ResetAccountPassword hanya disusun platform/provisioning/** dan akar CLI', () => {
    const users = prodFiles
      .filter((f) => /\bResetAccountPassword\b/.test(f.text))
      .map((f) => f.path);
    expect(users).toContain('cli.ts'); // cegah lulus kosong
    expect(users.filter((p) => !p.startsWith('platform/provisioning/') && p !== 'cli.ts')).toEqual(
      [],
    );
  });
});

// PLATFORM-012: fungsi pemeliharaan purge_* hanya dari platform/jobs/maintenance/, tanpa TenantContext/withTenant.
describe('job pemeliharaan tanpa tenant (PLATFORM-012)', () => {
  it('fungsi SQL purge_* hanya dipanggil dari platform/jobs/maintenance/', () => {
    const callers = prodFiles.filter((f) => /\bpurge_[a-z0-9_]+\b/.test(f.text)).map((f) => f.path);
    expect(callers).toContain('platform/jobs/maintenance/purge-auth.ts'); // cegah lulus kosong
    expect(callers.filter((p) => !p.startsWith('platform/jobs/maintenance/'))).toEqual([]);
  });

  it('berkas di platform/jobs/maintenance/ tidak memanggil mintTenantContext, forJob, atau withTenant', () => {
    const maintFiles = prodFiles.filter((f) => f.path.startsWith('platform/jobs/maintenance/'));
    expect(maintFiles.length).toBeGreaterThan(0); // cegah lulus kosong
    const offenders = maintFiles
      .filter((f) => /\b(mintTenantContext|forJob|withTenant)\b/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});
