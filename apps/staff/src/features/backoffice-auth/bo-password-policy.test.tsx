// @vitest-environment jsdom
import {
  BackofficeLoginResponseSchema,
  PasswordChangeRequestSchema,
  type PasswordRejectReason,
} from '@seduhin/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BO_PASSWORD,
  issueMockBoSession,
  setMockPasswordMinLength,
} from '../../../mocks/backoffice';
import { mockServer } from '../../../mocks/node';
import '../../../test/harness';
import { api, ApiFailure, NetworkFailure } from '../../lib/api';
import { boApi, boDb, startBoSession } from './bo-session';
import { PasswordChangeForm } from './password-form';
import { passwordChangeError, passwordReasonText } from './password-policy';

function renderForm(props: Partial<Parameters<typeof PasswordChangeForm>[0]> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onSubmit = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <PasswordChangeForm
        mode="forced"
        identity={['rina']}
        fixedCurrent={BO_PASSWORD}
        busy={false}
        serverError={null}
        submitLabel="Simpan"
        onSubmit={onSubmit}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { onSubmit };
}

describe('kebijakan & form kata sandi [CORE_IAM-006]', () => {
  let authCalls: string[] = [];
  const onReq = ({ request }: { request: Request }) => {
    const p = new URL(request.url).pathname;
    if (p.startsWith('/api/auth/')) authCalls.push(p);
  };
  beforeEach(() => {
    authCalls = [];
    mockServer.events.on('request:start', onReq);
  });
  afterEach(() => {
    mockServer.events.removeListener('request:start', onReq);
  });

  it('boApi: 401 LOGIN_FAILED tidak memicu refresh, retry, atau menghapus sesi', async () => {
    const s = issueMockBoSession('rina@kota.id', 'A');
    await startBoSession(s);
    const err: unknown = await boApi('/auth/password/change', BackofficeLoginResponseSchema, {
      method: 'POST',
      body: PasswordChangeRequestSchema.encode({
        currentPassword: 'salah-sekali',
        newPassword: 'frasa kopi pagi senopati',
      }),
    }).catch((e: unknown) => e);
    expect(err instanceof ApiFailure && err.error?.code).toBe('LOGIN_FAILED');
    expect(authCalls).toEqual(['/api/auth/password/change']);
    expect((await boDb.refresh.get('self'))?.refreshToken).toBe(s.refreshToken);
  });

  it('MSW mode wajib memverifikasi currentPassword (#94): salah → 401 UNAUTHENTICATED + tiket hangus', async () => {
    const loginErr: unknown = await api('/auth/login', {
      method: 'POST',
      auth: { anonymous: true },
      body: { email: 'baru@kota.id', password: BO_PASSWORD },
      schema: BackofficeLoginResponseSchema,
    }).catch((e: unknown) => e);
    expect(loginErr instanceof ApiFailure && loginErr.error?.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const ticket =
      loginErr instanceof ApiFailure && loginErr.error?.code === 'PASSWORD_CHANGE_REQUIRED'
        ? loginErr.error.details.changeTicket
        : '';

    const bad: unknown = await api('/auth/password/change', {
      method: 'POST',
      auth: { anonymous: true },
      body: PasswordChangeRequestSchema.encode({
        changeTicket: ticket,
        currentPassword: 'bukan-sandi-sementara',
        newPassword: 'frasa kopi pagi senopati',
      }),
      schema: BackofficeLoginResponseSchema,
    }).catch((e: unknown) => e);
    expect(bad instanceof ApiFailure && bad.error?.code).toBe('UNAUTHENTICATED');

    // Tiket asal hangus walau selanjutnya mengirim currentPassword yang benar.
    const replay: unknown = await api('/auth/password/change', {
      method: 'POST',
      auth: { anonymous: true },
      body: PasswordChangeRequestSchema.encode({
        changeTicket: ticket,
        currentPassword: BO_PASSWORD,
        newPassword: 'frasa kopi pagi senopati',
      }),
      schema: BackofficeLoginResponseSchema,
    }).catch((e: unknown) => e);
    expect(replay instanceof ApiFailure && replay.error?.code).toBe('UNAUTHENTICATED');
  });

  it('indikator panjang memakai passwordLength (NFC) dan petunjuk checkPassword berubah saat mengetik', async () => {
    const user = userEvent.setup();
    renderForm();

    const input = screen.getByLabelText<HTMLInputElement>('Kata sandi baru');
    expect(input.autocomplete).toBe('new-password');
    expect(input.type).toBe('password');

    // Tombol tampil/sembunyi
    const toggle = screen.getByRole('button', { name: /Tampilkan kata sandi baru/i });
    await user.click(toggle);
    expect(input.type).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    // NFC: 14× (e + combining acute) = 28 UTF-16 code units, tapi 14 code point NFC → too_short!
    await user.click(input);
    await user.paste('e\u0301'.repeat(14));
    expect(screen.getByTestId('password-length').textContent).toContain('14 / minimal 15 karakter');
    expect(document.querySelector('[data-rule="too_short"]')?.getAttribute('data-state')).toBe(
      'fail',
    );

    // Tambah 1 huruf berbeda → 15 code point NFC (lolos too_short & bukan repetisi tunggal).
    await user.type(input, 'x');
    expect(screen.getByTestId('password-length').textContent).toContain('15 / minimal 15 karakter');
    expect(document.querySelector('[data-rule="too_short"]')?.getAttribute('data-state')).toBe(
      'ok',
    );

    // Sandi umum → common fail (daftar common dimuat asinkron).
    await user.clear(input);
    await user.paste('passwordpassword');
    await waitFor(() => {
      expect(document.querySelector('[data-rule="common"]')?.getAttribute('data-state')).toBe(
        'fail',
      );
    });

    // Kata konteks email / seduhin → contains_identity fail.
    await user.clear(input);
    await user.paste('rina12345678901');
    expect(
      document.querySelector('[data-rule="contains_identity"]')?.getAttribute('data-state'),
    ).toBe('fail');

    // Sama dengan sandi saat ini → same_as_current fail.
    await user.clear(input);
    await user.paste(BO_PASSWORD);
    expect(
      document.querySelector('[data-rule="same_as_current"]')?.getAttribute('data-state'),
    ).toBe('fail');

    // >128 karakter → too_long fail.
    await user.clear(input);
    await user.paste('kopi pagi '.repeat(14));
    expect(document.querySelector('[data-rule="too_long"]')?.getAttribute('data-state')).toBe(
      'fail',
    );
  });

  it('mengikuti setelan auth.password_min_length non-default dari GET /auth/password-policy', async () => {
    setMockPasswordMinLength(20);
    const user = userEvent.setup();
    renderForm();

    await waitFor(() => {
      expect(screen.getByTestId('password-length').textContent).toContain('minimal 20 karakter');
    });
    await user.type(screen.getByLabelText('Kata sandi baru'), 'kopi arabika 19 kar');
    expect(document.querySelector('[data-rule="too_short"]')?.getAttribute('data-state')).toBe(
      'fail',
    );
    await user.type(screen.getByLabelText('Kata sandi baru'), '!');
    expect(document.querySelector('[data-rule="too_short"]')?.getAttribute('data-state')).toBe(
      'ok',
    );
  });

  it('memetakan semua alasan 422 PASSWORD_POLICY, 401 LOGIN_FAILED, UNAUTHENTICATED, dan jaringan', () => {
    const reasons: PasswordRejectReason[] = [
      'too_short',
      'too_long',
      'common',
      'contains_identity',
      'same_as_current',
    ];
    for (const r of reasons) expect(passwordReasonText(r, 15).length).toBeGreaterThan(10);

    const policyErr = new ApiFailure(422, {
      code: 'PASSWORD_POLICY',
      message: 'PASSWORD_POLICY',
      details: { reasons: ['common', 'contains_identity'] },
    });
    expect(passwordChangeError(policyErr, 'forced', 15).reasons).toEqual([
      'common',
      'contains_identity',
    ]);
    expect(
      passwordChangeError(
        new ApiFailure(401, { code: 'LOGIN_FAILED', message: 'LOGIN_FAILED' }),
        'voluntary',
        15,
      ).message,
    ).toMatch(/salah.*dikunci sementara/i);
    expect(
      passwordChangeError(
        new ApiFailure(401, { code: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' }),
        'forced',
        15,
      ).message,
    ).toMatch(/Tiket.*kedaluwarsa/i);
    expect(passwordChangeError(new NetworkFailure('offline'), 'forced', 15).message).toMatch(
      /koneksi/i,
    );
  });
});
