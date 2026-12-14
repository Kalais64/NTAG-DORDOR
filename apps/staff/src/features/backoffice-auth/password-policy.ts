import {
  checkPassword,
  loadCommonPasswords,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH_DEFAULT,
  passwordLength,
  PasswordPolicyResponseSchema,
  type ApiErrorCode,
  type PasswordPolicyResponse,
  type PasswordRejectReason,
} from '@seduhin/contracts';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

import { api, ApiFailure, NetworkFailure } from '../../lib/api';
import { commonErrorText } from '../../lib/error-text';

const DEFAULT_POLICY: PasswordPolicyResponse = {
  minLength: PASSWORD_MIN_LENGTH_DEFAULT,
  maxLength: PASSWORD_MAX_LENGTH,
};
const EMPTY_SET: ReadonlySet<string> = new Set();

/** `GET /auth/password-policy` (publik): panjang minimum dari setelan platform. */
export const boPasswordPolicyQuery = queryOptions({
  queryKey: ['auth', 'password-policy'] as const,
  queryFn: () =>
    api('/auth/password-policy', {
      auth: { anonymous: true },
      schema: PasswordPolicyResponseSchema,
    }),
  staleTime: 5 * 60_000,
});

const REASON_TEXT: Record<Exclude<PasswordRejectReason, 'too_short'>, string> = {
  too_long: `Maksimal ${String(PASSWORD_MAX_LENGTH)} karakter.`,
  common: 'Kata sandi terlalu umum atau pola berulang. Gunakan frasa unik.',
  contains_identity: 'Jangan hanya memakai nama email, brand, atau "seduhin".',
  same_as_current: 'Kata sandi baru harus berbeda dari kata sandi saat ini.',
};
export const passwordReasonText = (r: PasswordRejectReason, minLength: number) =>
  r === 'too_short' ? `Minimal ${String(minLength)} karakter.` : REASON_TEXT[r];

export interface PasswordErrorView {
  message: string;
  reasons: readonly PasswordRejectReason[];
}

const CODE_TEXT: Partial<Record<ApiErrorCode, string>> = {
  LOGIN_FAILED:
    'Kata sandi saat ini salah atau akun sedang dikunci sementara setelah beberapa kali gagal.',
  NO_ACTIVE_MEMBERSHIP: 'Akun ini belum terhubung ke brand aktif mana pun. Hubungi pemilik brand.',
};

export function passwordChangeError(
  e: unknown,
  mode: 'forced' | 'voluntary',
  minLength: number,
): PasswordErrorView {
  if (e instanceof NetworkFailure)
    return { message: 'Butuh koneksi. Periksa internet lalu coba lagi.', reasons: [] };
  const err = e instanceof ApiFailure ? e.error : null;
  if (err?.code === 'PASSWORD_POLICY')
    return {
      message: err.details.reasons.map((r) => passwordReasonText(r, minLength)).join(' '),
      reasons: err.details.reasons,
    };
  if (err?.code === 'UNAUTHENTICATED')
    return {
      message:
        mode === 'forced'
          ? 'Tiket ganti kata sandi sudah kedaluwarsa atau tidak berlaku. Masuk lagi untuk melanjutkan.'
          : 'Sesi berakhir. Masuk lagi ke backoffice.',
      reasons: [],
    };
  return { message: (err && CODE_TEXT[err.code]) ?? commonErrorText(e), reasons: [] };
}

/** Petunjuk langsung kata sandi: memakai `passwordLength`, `checkPassword`, dan `loadCommonPasswords` kontrak. */
export function usePasswordGuidance(
  pw: string,
  opts: { identity: readonly string[]; current?: string },
) {
  const policy = useQuery(boPasswordPolicyQuery).data ?? DEFAULT_POLICY;
  const [common, setCommon] = useState<ReadonlySet<string>>(EMPTY_SET);
  useEffect(() => {
    let live = true;
    void loadCommonPasswords().then((s) => {
      if (live) setCommon(s);
    });
    return () => {
      live = false;
    };
  }, []);
  const length = useMemo(() => passwordLength(pw), [pw]);
  const result = useMemo(
    () => checkPassword(pw, { minLength: policy.minLength, ...opts, common }),
    [pw, policy.minLength, opts, common],
  );
  return { policy, length, result };
}
