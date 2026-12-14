import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';
import {
  API_PREFIX,
  ApiErrorSchema,
  BackofficeLoginResponseSchema,
  CreateOutletResultSchema,
  PaymentMethodsResponseSchema,
  ProvisionTenantResultSchema,
} from '@seduhin/contracts';
import { z } from 'zod';

// E2E backoffice terhadap API nyata (bukan MSW, lintas origin seperti pemilik `:5173` → `:3000`):
// buat akun & outlet runtime via CLI (`provision:tenant` + `outlet:create`) → ganti sandi wajib lewat API →
// login di browser → ubah & Simpan pajak/SC (`PUT`) dan metode bayar (`PATCH`) → muat ulang untuk verifikasi DB.
// Jalankan: `set -a; source .env; set +a` lalu `E2E_BASE_URL=http://localhost:5173 pnpm --filter @seduhin/staff e2e:api`.
test.skip(
  process.env.E2E_API !== '1',
  'E2E API nyata dilewati: set E2E_API=1 (+ DATABASE_URL dari .env) lalu `pnpm e2e:api`.',
);

const API_URL = (
  process.env.E2E_API_URL ??
  process.env.VITE_API_BASE_URL ??
  'http://localhost:3000'
).replace(/\/+$/, '');
const API_ORIGIN = new URL(API_URL).origin;
const API_CLI = resolve(dirname(fileURLToPath(import.meta.url)), '../../../api/dist/cli.js');

const FixtureSchema = z.object({
  email: z.email(),
  password: z.string().min(15),
  tenantName: z.string().min(1),
  outletId: z.uuid(),
  outletName: z.string().min(1),
  outletCode: z.string().min(2),
});
type BoFixture = z.output<typeof FixtureSchema>;

const ChangeTicketDetailsSchema = z.object({ changeTicket: z.jwt() });

interface ProjectPlan {
  tax: string;
  sc: string;
  rounding: 'down' | 'none';
  unit?: 'Rp500' | 'Rp1.000';
  edcLabel: string;
}

const DEFAULT_PLAN: ProjectPlan = {
  tax: '8',
  sc: '5',
  rounding: 'down',
  unit: 'Rp500',
  edcLabel: 'Kartu Debit 1',
};

const PROJECT_PLAN: Partial<Record<string, ProjectPlan>> = {
  'android-tablet-landscape': DEFAULT_PLAN,
  'ipad-landscape': { tax: '9', sc: '6', rounding: 'none', edcLabel: 'Kartu Debit 2' },
  'android-tablet-chrome': {
    tax: '7,5',
    sc: '7',
    rounding: 'down',
    unit: 'Rp1.000',
    edcLabel: 'Kartu Debit 3',
  },
  'ipad-safari': { tax: '10', sc: '8', rounding: 'none', edcLabel: 'Kartu Debit 4' },
};

function fixtureCachePath(databaseUrl: string): string {
  const hash = createHash('sha256').update(`${databaseUrl}|${API_URL}`).digest('hex').slice(0, 12);
  return join(tmpdir(), `seduhin-e2e-bo-${hash}.json`);
}

function runApiCli(args: readonly string[]): unknown {
  if (!process.env.DATABASE_URL) {
    throw new Error(
      'DATABASE_URL kosong: muat .env (`set -a; source .env; set +a`) sebelum menjalankan e2e:api.',
    );
  }
  if (!existsSync(API_CLI)) {
    throw new Error(
      `${API_CLI} tidak ditemukan: jalankan \`pnpm --filter @seduhin/api build\` terlebih dahulu.`,
    );
  }
  let stdout: string;
  try {
    stdout = execFileSync(process.execPath, [API_CLI, ...args], {
      encoding: 'utf8',
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    const out =
      err instanceof Error && 'stdout' in err && typeof err.stdout === 'string'
        ? err.stdout.trim()
        : '';
    const stderr =
      err instanceof Error && 'stderr' in err && typeof err.stderr === 'string'
        ? err.stderr.trim()
        : '';
    throw new Error(
      `CLI ${args[0] ?? ''} gagal: ${out || stderr || (err instanceof Error ? err.message : String(err))}`,
      { cause: err },
    );
  }
  const line = stdout.split('\n').at(-1) ?? '';
  return JSON.parse(line) as unknown;
}

async function waitForOutletDefaults(outletId: string, accessToken: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  const headers = { Authorization: `Bearer ${accessToken}` };
  let lastStatus = '';
  while (Date.now() < deadline) {
    const [taxRes, pmRes] = await Promise.all([
      fetch(`${API_URL}${API_PREFIX}/outlets/${outletId}/tax-settings`, { headers }),
      fetch(`${API_URL}${API_PREFIX}/outlets/${outletId}/payment-methods`, { headers }),
    ]);
    if (taxRes.ok && pmRes.ok) {
      const pm = PaymentMethodsResponseSchema.parse(await pmRes.json());
      if (pm.methods.length > 0) return;
    }
    lastStatus = `tax=${String(taxRes.status)} pm=${String(pmRes.status)}`;
    await new Promise((r) => {
      setTimeout(r, 250);
    });
  }
  throw new Error(
    `Setelan bawaan outlet (${outletId}) belum siap dalam 15 detik (${lastStatus}). Pastikan OUTBOX_RELAY=on dan OUTBOX_WORKER=on pada API.`,
  );
}

/** Pakai ulang akun uji di DB yang sama (hindari kena batas `provisioning.max_per_hour=5` saat run berulang). */
async function tryReuseFixture(cachePath: string): Promise<BoFixture | null> {
  if (process.env.E2E_BO_FRESH === '1' || !existsSync(cachePath)) return null;
  let cached: BoFixture;
  try {
    cached = FixtureSchema.parse(JSON.parse(readFileSync(cachePath, 'utf8')));
  } catch {
    return null;
  }
  const res = await fetch(`${API_URL}${API_PREFIX}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: cached.email, password: cached.password }),
  });
  if (!res.ok) return null;
  const parsed = BackofficeLoginResponseSchema.safeParse(await res.json());
  if (!parsed.success || parsed.data.next !== 'session') return null;
  const check = await fetch(`${API_URL}${API_PREFIX}/outlets/${cached.outletId}/tax-settings`, {
    headers: { Authorization: `Bearer ${parsed.data.accessToken}` },
  });
  return check.ok ? cached : null;
}

async function ensureBackofficeFixture(): Promise<BoFixture> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL kosong: muat .env (`set -a; source .env; set +a`) sebelum menjalankan e2e:api.',
    );
  }
  const cachePath = fixtureCachePath(databaseUrl);
  const reused = await tryReuseFixture(cachePath);
  if (reused) return reused;

  const suffix = randomBytes(4).toString('hex').toUpperCase();
  const tenantCode = `BO${suffix}`;
  const tenantName = `Kopi Uji ${suffix}`;
  const email = `owner-${suffix.toLowerCase()}@uji.contoh.id`;
  const outletCode = 'SNP';
  const outletName = 'Senopati Uji';

  const prov = ProvisionTenantResultSchema.parse(
    runApiCli([
      'provision:tenant',
      '--code',
      tenantCode,
      '--name',
      tenantName,
      '--owner-email',
      email,
      '--owner-name',
      'Owner Uji',
      '--note',
      'e2e real-api backoffice',
    ]),
  );
  if (!prov.ok || !prov.accountCreated || !prov.tempPassword) {
    throw new Error(`provision:tenant gagal: ${JSON.stringify(prov)}`);
  }

  const outlet = CreateOutletResultSchema.parse(
    runApiCli([
      'outlet:create',
      '--tenant-code',
      tenantCode,
      '--code',
      outletCode,
      '--name',
      outletName,
      '--note',
      'e2e real-api backoffice',
    ]),
  );
  if (!outlet.ok) {
    throw new Error(`outlet:create gagal: ${JSON.stringify(outlet)}`);
  }

  // Login awal dengan sandi sementara → wajib 403 PASSWORD_CHANGE_REQUIRED + changeTicket.
  const firstLogin = await fetch(`${API_URL}${API_PREFIX}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: prov.tempPassword }),
  });
  if (firstLogin.status !== 403) {
    throw new Error(
      `Login sandi sementara seharusnya 403 PASSWORD_CHANGE_REQUIRED, dapat ${String(firstLogin.status)}`,
    );
  }
  const firstErr = ApiErrorSchema.parse(await firstLogin.json());
  if (firstErr.code !== 'PASSWORD_CHANGE_REQUIRED') {
    throw new Error(`Kode galat login awal tidak sesuai: ${firstErr.code}`);
  }
  const { changeTicket } = ChangeTicketDetailsSchema.parse(firstErr.details);

  // Ganti sandi wajib lewat API dengan frasa acak runtime (≥15 karakter, lolos kebijakan NIST).
  const password = `Rasa-${randomBytes(15).toString('base64url')}`;
  const changed = await fetch(`${API_URL}${API_PREFIX}/auth/password/change`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      changeTicket,
      currentPassword: prov.tempPassword,
      newPassword: password,
    }),
  });
  if (!changed.ok) {
    throw new Error(`POST /api/auth/password/change gagal: HTTP ${String(changed.status)}`);
  }
  const session = BackofficeLoginResponseSchema.parse(await changed.json());
  if (session.next !== 'session') {
    throw new Error(`Respons ganti sandi seharusnya next=session, dapat ${session.next}`);
  }

  await waitForOutletDefaults(outlet.outletId, session.accessToken);

  const fixture: BoFixture = {
    email,
    password,
    tenantName,
    outletId: outlet.outletId,
    outletName,
    outletCode,
  };
  writeFileSync(cachePath, JSON.stringify(fixture), { mode: 0o600 });
  return fixture;
}

async function loginAndOpenSettings(page: Page, fx: BoFixture) {
  await page.goto('/backoffice/login');
  await page.getByLabel('Email').fill(fx.email);
  await page.getByLabel('Kata sandi').fill(fx.password);
  await page.getByRole('button', { name: 'Masuk' }).click();

  await expect(page).toHaveURL(/\/backoffice$/);
  await expect(page.getByRole('heading', { name: fx.tenantName })).toBeVisible();
  await expect(page.getByText('DASBOR HARI INI')).toBeVisible();

  await page.getByRole('link', { name: 'Setelan outlet' }).click();
  await expect(page).toHaveURL(new RegExp(`/backoffice/outlets/${fx.outletId}/settings$`));
  await expect(
    page.getByRole('heading', { level: 1, name: `Setelan ${fx.outletName}` }),
  ).toBeVisible();
}

let fixture: BoFixture | undefined;

test.beforeAll(async () => {
  fixture = await ensureBackofficeFixture();
});

test('backoffice: login → ubah & simpan pajak/SC (PUT lintas origin) + bertahan setelah muat ulang', async ({
  page,
}, testInfo) => {
  if (!fixture) throw new Error('Fixture backoffice belum disiapkan.');
  const fx = fixture;
  const plan = PROJECT_PLAN[testInfo.project.name] ?? DEFAULT_PLAN;

  await loginAndOpenSettings(page, fx);

  const region = page.getByRole('region', { name: 'Pajak & service charge' });
  const taxInput = region.getByLabel('Tarif PB1', { exact: true });
  const scInput = region.getByLabel('Service charge', { exact: true });
  await expect(taxInput).toBeVisible();

  const putResponses: { url: string; status: number }[] = [];
  page.on('response', (res) => {
    if (
      res.request().method() === 'PUT' &&
      res.url().endsWith(`${API_PREFIX}/outlets/${fx.outletId}/tax-settings`)
    ) {
      putResponses.push({ url: res.url(), status: res.status() });
    }
  });

  await taxInput.fill(plan.tax);
  await scInput.fill(plan.sc);
  if (plan.rounding === 'down') {
    await region.getByRole('radio', { name: 'Ke bawah' }).click();
    if (plan.unit) await region.getByRole('radio', { name: plan.unit }).click();
  } else {
    await region.getByRole('radio', { name: 'Tanpa pembulatan' }).click();
  }

  const save = region.getByRole('button', { name: 'Simpan' });
  await expect(save).toBeEnabled();
  await save.click();

  await expect(region.getByRole('status')).toContainText('Tersimpan');
  await expect(region.getByRole('status')).toContainText(
    'Berlaku untuk order baru mulai sekarang.',
  );
  await expect(region.getByRole('alert')).toHaveCount(0);

  expect(putResponses).toHaveLength(1);
  const putRes = putResponses[0];
  expect(putRes?.status).toBe(200);
  const putOrigin = new URL(putRes?.url ?? '').origin;
  expect(putOrigin).toBe(API_ORIGIN);
  expect(putOrigin).not.toBe(new URL(page.url()).origin);

  // Muat ulang: verifikasi refresh token backoffice bekerja & nilai bertahan di PostgreSQL.
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/backoffice/outlets/${fx.outletId}/settings$`));
  await expect(taxInput).toHaveValue(plan.tax);
  await expect(scInput).toHaveValue(plan.sc);
});

test('backoffice: login → ubah & simpan metode bayar (PATCH lintas origin) + bertahan setelah muat ulang', async ({
  page,
}, testInfo) => {
  if (!fixture) throw new Error('Fixture backoffice belum disiapkan.');
  const fx = fixture;
  const plan = PROJECT_PLAN[testInfo.project.name] ?? DEFAULT_PLAN;

  await loginAndOpenSettings(page, fx);

  const region = page.getByRole('region', { name: 'Metode bayar' });
  const cash = region.getByRole('group', { name: 'Tunai' });
  await expect(cash).toBeVisible();
  await expect(cash.getByRole('switch', { name: 'Aktif' })).toHaveAttribute('aria-checked', 'true');
  await expect(cash.getByRole('switch', { name: 'Aktif' })).toBeDisabled();

  const qris = region.getByRole('group', { name: 'QRIS' });
  const edc = region.locator('[role="group"]').filter({ hasText: 'Kartu / EDC' });
  const gofood = region.getByRole('group', { name: 'GoFood' });

  const qrisActive = qris.getByRole('switch', { name: 'Aktif' });
  const edcRef = edc.getByRole('switch', { name: 'Wajib no. referensi' });
  const edcLabel = edc.getByLabel('Label');
  const gofoodActive = gofood.getByRole('switch', { name: 'Aktif' });

  const nextQris = (await qrisActive.getAttribute('aria-checked')) === 'true' ? 'false' : 'true';
  const nextEdcRef = (await edcRef.getAttribute('aria-checked')) === 'true' ? 'false' : 'true';
  const nextGofood =
    (await gofoodActive.getAttribute('aria-checked')) === 'true' ? 'false' : 'true';

  const patchResponses: { url: string; status: number }[] = [];
  page.on('response', (res) => {
    if (
      res.request().method() === 'PATCH' &&
      res.url().includes(`${API_PREFIX}/outlets/${fx.outletId}/payment-methods/`)
    ) {
      patchResponses.push({ url: res.url(), status: res.status() });
    }
  });

  await qrisActive.click();
  await edcRef.click();
  await edcLabel.fill(plan.edcLabel);
  await gofoodActive.click();

  const save = region.getByRole('button', { name: 'Simpan metode bayar' });
  await expect(save).toBeEnabled();
  await save.click();

  await expect(region.getByRole('status')).toHaveText('Setelan metode bayar tersimpan.');
  await expect(region.getByRole('alert')).toHaveCount(0);
  await expect(region.getByRole('group', { name: plan.edcLabel })).toBeVisible();

  expect(patchResponses).toHaveLength(3);
  const pageOrigin = new URL(page.url()).origin;
  for (const res of patchResponses) {
    expect(res.status).toBe(200);
    const origin = new URL(res.url).origin;
    expect(origin).toBe(API_ORIGIN);
    expect(origin).not.toBe(pageOrigin);
  }

  // Muat ulang: verifikasi perubahan metode bayar bertahan di PostgreSQL.
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/backoffice/outlets/${fx.outletId}/settings$`));
  await expect(region.getByRole('group', { name: plan.edcLabel })).toBeVisible();
  await expect(qris.getByRole('switch', { name: 'Aktif' })).toHaveAttribute(
    'aria-checked',
    nextQris,
  );
  await expect(edc.getByRole('switch', { name: 'Wajib no. referensi' })).toHaveAttribute(
    'aria-checked',
    nextEdcRef,
  );
  await expect(gofood.getByRole('switch', { name: 'Aktif' })).toHaveAttribute(
    'aria-checked',
    nextGofood,
  );
});
