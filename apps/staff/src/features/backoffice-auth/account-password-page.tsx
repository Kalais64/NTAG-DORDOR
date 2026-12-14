import {
  BackofficeLoginResponseSchema,
  PASSWORD_MIN_LENGTH_DEFAULT,
  PasswordChangeRequestSchema,
} from '@seduhin/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';

import { Shell } from '../../components/shell';
import { ApiFailure } from '../../lib/api';
import { boMeQuery } from './backoffice-home';
import { boApi, startBoSession } from './bo-session';
import { PasswordChangeForm } from './password-form';
import { passwordChangeError, type PasswordErrorView } from './password-policy';

/** Mode sukarela (CORE_IAM-006): dari menu akun backoffice; sukses → sesi baru, sesi perangkat lain dicabut. */
export function AccountPasswordPage() {
  const me = useQuery(boMeQuery);
  const [serverError, setServerError] = useState<PasswordErrorView | null>(null);
  const [saved, setSaved] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [clearCurrentKey, setClearCurrentKey] = useState(0);

  const identity = useMemo(
    () => (me.data ? [me.data.account.email.split('@')[0] ?? '', me.data.tenant.name] : []),
    [me.data],
  );

  const change = useMutation({
    mutationFn: (v: { currentPassword: string; newPassword: string; minLength: number }) =>
      boApi('/auth/password/change', BackofficeLoginResponseSchema, {
        method: 'POST',
        body: PasswordChangeRequestSchema.encode({
          currentPassword: v.currentPassword,
          newPassword: v.newPassword,
        }),
      }),
    onSuccess: async (res) => {
      if (res.next === 'session') await startBoSession(res);
      setServerError(null);
      setSaved(true);
      setFormKey((k) => k + 1);
    },
    onError: (e, vars) => {
      setSaved(false);
      if (e instanceof ApiFailure && e.error?.code === 'LOGIN_FAILED')
        setClearCurrentKey((k) => k + 1);
      setServerError(
        passwordChangeError(e, 'voluntary', vars.minLength || PASSWORD_MIN_LENGTH_DEFAULT),
      );
    },
  });

  const actions = (
    <Link
      to="/backoffice"
      className="inline-flex min-h-11 items-center rounded-full border border-field-line bg-chip px-4 text-sm font-bold"
    >
      Dasbor
    </Link>
  );

  return (
    <Shell app="BACKOFFICE" title="Ganti kata sandi" actions={actions}>
      <section className="glass-panel mx-auto mt-4 flex w-full max-w-md flex-col gap-3 rounded-[28px] p-5">
        {saved && (
          <div
            role="status"
            className="flex flex-col gap-2 rounded-2xl border border-field-line bg-card p-3 text-sm font-semibold text-accent"
          >
            <p>Kata sandi berhasil diperbarui. Sesi aktif di perangkat lain telah dicabut.</p>
            <Link to="/backoffice" className="underline">
              Kembali ke dasbor
            </Link>
          </div>
        )}
        <PasswordChangeForm
          key={formKey}
          mode="voluntary"
          identity={identity}
          intro="Setelah kata sandi diganti, sesi Anda di perangkat lain akan otomatis dicabut."
          busy={change.isPending}
          serverError={serverError}
          submitLabel="Simpan kata sandi baru"
          clearCurrentKey={clearCurrentKey}
          onSubmit={(data) => {
            setServerError(null);
            setSaved(false);
            change.mutate(data);
          }}
        />
      </section>
    </Shell>
  );
}
