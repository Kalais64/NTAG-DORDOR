import {
  BACKOFFICE_LOGIN_FAILED_MESSAGE,
  BackofficeLoginRequestSchema,
  BackofficeLoginResponseSchema,
  BackofficeSessionSchema,
  SelectTenantRequestSchema,
  type ApiErrorCode,
  type BackofficeLoginRequest,
  type BackofficeLoginResponse,
  type BackofficeSession,
} from '@seduhin/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState, type SyntheticEvent } from 'react';

import { Button } from '../../components/button';
import { Shell } from '../../components/shell';
import { api, ApiFailure, NetworkFailure } from '../../lib/api';
import { commonErrorText } from '../../lib/error-text';
import { startBoSession } from './bo-session';

type Tenants = Extract<BackofficeLoginResponse, { next: 'select_tenant' }>['tenants'];

/**
 * Pesan dari `code`. 401 `LOGIN_FAILED` = SATU pesan untuk email tak dikenal, sandi salah, akun terkunci, atau
 * nonaktif (ADR-002 Adendum 3 butir 8) — jangan membedakannya di sini.
 */
const BO_LOGIN_TEXT: Partial<Record<ApiErrorCode, string>> = {
  LOGIN_FAILED: BACKOFFICE_LOGIN_FAILED_MESSAGE,
  NOT_A_MEMBER:
    'Akun ini bukan lagi anggota aktif brand itu. Masuk lagi untuk melihat brand yang tersedia.',
  NO_ACTIVE_MEMBERSHIP: 'Akun ini belum terhubung ke brand aktif mana pun. Hubungi pemilik brand.',
  PASSWORD_CHANGE_REQUIRED:
    'Kata sandi sementara wajib diganti sebelum masuk. Hubungi operator Seduhin.',
  UNAUTHENTICATED: 'Waktu memilih brand habis. Masuk lagi.',
};

export function boLoginErrorText(e: unknown): string {
  if (e instanceof NetworkFailure) return 'Butuh koneksi. Periksa internet lalu coba lagi.';
  const code = e instanceof ApiFailure ? e.error?.code : undefined;
  return (code && BO_LOGIN_TEXT[code]) ?? commonErrorText(e);
}

const FIELD = 'min-h-12 rounded-2xl border border-field-line bg-field px-3 text-base';

export function BackofficeLoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tenants, setTenants] = useState<Tenants | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const enter = async (s: BackofficeSession) => {
    await startBoSession(s);
    queryClient.removeQueries({ queryKey: ['bo'] });
    await navigate({ to: '/backoffice' });
  };
  const onError = (e: unknown) => {
    setPassword('');
    setTenants(null); // Tiket berbagi satu `jti`: setelah satu ditolak, semuanya hangus → login ulang.
    setMessage(boLoginErrorText(e));
  };

  const login = useMutation({
    mutationFn: (body: BackofficeLoginRequest) =>
      api('/auth/login', {
        method: 'POST',
        auth: { anonymous: true },
        body,
        schema: BackofficeLoginResponseSchema,
      }),
    onSuccess: async (res) => {
      // Satu brand → server langsung memberi sesi; >1 → daftar brand, tiap baris membawa tiketnya sendiri.
      if (res.next === 'session') await enter(res);
      else setTenants(res.tenants);
    },
    onError,
  });
  const select = useMutation({
    mutationFn: (loginTicket: string) =>
      api('/auth/select-tenant', {
        method: 'POST',
        auth: { anonymous: true },
        body: SelectTenantRequestSchema.encode({ loginTicket }),
        schema: BackofficeSessionSchema,
      }),
    onSuccess: enter,
    onError,
  });

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const body = BackofficeLoginRequestSchema.safeParse({ email, password });
    if (!body.success) {
      setMessage('Isi email yang valid dan kata sandi.');
      return;
    }
    setMessage(null);
    login.mutate(body.data);
  };
  const busy = login.isPending || select.isPending;

  return (
    <Shell app="BACKOFFICE" title={tenants ? 'Pilih brand' : 'Masuk backoffice'}>
      <section className="glass-panel mx-auto mt-4 flex w-full max-w-md flex-col gap-3 rounded-[28px] p-5">
        {tenants ? (
          <>
            <h2 className="font-display text-xs font-bold tracking-[0.1em] text-ink-dim">
              AKUN INI PUNYA BEBERAPA BRAND
            </h2>
            <ul className="grid gap-2" aria-label="Daftar brand">
              {tenants.map((t) => (
                <li key={t.tenantId}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setMessage(null);
                      select.mutate(t.loginTicket);
                    }}
                    className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-field-line bg-card px-3 text-left font-bold disabled:opacity-40"
                  >
                    <span className="bg-badge flex size-9 items-center justify-center rounded-xl font-display">
                      {t.name.charAt(0)}
                    </span>
                    {t.name}
                  </button>
                </li>
              ))}
            </ul>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setTenants(null);
              }}
            >
              Ganti akun
            </Button>
          </>
        ) : (
          <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
            <label htmlFor="bo-email" className="text-sm font-bold">
              Email
            </label>
            <input
              id="bo-email"
              type="email"
              autoComplete="username"
              inputMode="email"
              autoCapitalize="none"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              className={FIELD}
            />
            <label htmlFor="bo-password" className="text-sm font-bold">
              Kata sandi
            </label>
            <input
              id="bo-password"
              type="password"
              autoComplete="current-password"
              maxLength={128}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
              className={FIELD}
            />
            <Button type="submit" variant="primary" size="lg" disabled={busy}>
              {login.isPending ? 'Memeriksa…' : 'Masuk'}
            </Button>
          </form>
        )}
        <p role="alert" className="min-h-5 text-sm font-semibold text-danger">
          {message}
        </p>
      </section>
    </Shell>
  );
}
