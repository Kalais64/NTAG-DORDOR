import { BackofficeMeResponseSchema, PERMISSION } from '@seduhin/contracts';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Button } from '../../components/button';
import { Shell } from '../../components/shell';
import { commonErrorText } from '../../lib/error-text';
import { boGet, endBoSession, refreshBo, useBoAccess } from './bo-session';

/** `GET /bo/me`: user, brand, outlet + izin per outlet milik sesi backoffice. */
export const boMeQuery = queryOptions({
  queryKey: ['bo', 'me'] as const,
  queryFn: () => boGet('/bo/me', BackofficeMeResponseSchema),
  staleTime: 60_000,
});

/**
 * Butuh sesi backoffice. Access token tidak ada di memori (muat ulang halaman, 401) → refresh dari IndexedDB dulu;
 * ditolak / tidak ada → layar login. Offline → pesan + coba lagi, sesi tetap.
 */
export function RequireBackoffice({ children }: { children: ReactNode }) {
  const access = useBoAccess();
  const [check, setCheck] = useState<{ state: 'checking' | 'none' } | { error: unknown }>({
    state: 'checking',
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (access) return;
    let live = true;
    refreshBo().then(
      (token) => {
        if (live && token === null) setCheck({ state: 'none' });
      },
      (error: unknown) => {
        if (live) setCheck({ error });
      },
    );
    return () => {
      live = false;
    };
  }, [access, attempt]);
  if (access) return children;
  if ('error' in check)
    return (
      <Shell app="BACKOFFICE" title="Backoffice">
        <p
          role="alert"
          className="glass-panel mx-auto mt-4 max-w-xl rounded-[28px] p-5 font-semibold"
        >
          {commonErrorText(check.error)}
        </p>
        <Button
          className="mx-auto mt-3"
          onClick={() => {
            setCheck({ state: 'checking' });
            setAttempt((n) => n + 1);
          }}
        >
          Coba lagi
        </Button>
      </Shell>
    );
  return check.state === 'none' ? <Navigate to="/backoffice/login" /> : null;
}

/** Menu akun backoffice (CORE_IAM-006): tampilkan identitas akun + tautan ganti kata sandi. */
function AccountMenu({ name, email }: { name?: string; email?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <Button
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Menu akun"
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        {name ? `Akun · ${name}` : 'Akun'}
      </Button>
      {open && (
        <div
          role="menu"
          aria-label="Menu akun"
          className="glass-panel absolute right-0 z-20 mt-2 flex min-w-56 flex-col gap-2 rounded-2xl p-3"
        >
          {email && (
            <div className="border-b border-field-line pb-2 text-xs">
              <p className="font-bold text-ink">{name}</p>
              <p className="break-all text-ink-dim">{email}</p>
            </div>
          )}
          <Link
            role="menuitem"
            to="/backoffice/account/password"
            onClick={() => {
              setOpen(false);
            }}
            className="inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-bold text-ink hover:bg-field"
          >
            Ganti kata sandi
          </Link>
        </div>
      )}
    </div>
  );
}

/** Shell backoffice (AC5): nama brand, pemilih outlet, menu akun, Keluar; halaman awal kosong "Dasbor hari ini". */
export function BackofficeHome() {
  const queryClient = useQueryClient();
  const me = useQuery(boMeQuery);
  const [outletId, setOutletId] = useState<string | null>(null);
  const outlets = me.data?.outlets ?? [];
  const outlet = outlets.find((o) => o.id === outletId) ?? outlets[0];

  const logout = () => {
    void endBoSession();
    queryClient.removeQueries({ queryKey: ['bo'] });
  };
  const actions = (
    <>
      {outlets.length > 0 && (
        <select
          aria-label="Outlet"
          value={outlet?.id}
          onChange={(e) => {
            setOutletId(e.target.value);
          }}
          className="min-h-11 rounded-full border border-field-line bg-chip px-4 text-sm font-bold"
        >
          {outlets.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name} · {o.code}
            </option>
          ))}
        </select>
      )}
      {outlet?.permissions.includes(PERMISSION.iamOutletSettingsView) && (
        <Link
          to="/backoffice/outlets/$outletId/settings"
          params={{ outletId: outlet.id }}
          className="inline-flex min-h-11 items-center rounded-full border border-field-line bg-chip px-4 text-sm font-bold"
        >
          Setelan outlet
        </Link>
      )}
      {outlets.some((o) => o.permissions.includes(PERMISSION.iamStaffManage)) && (
        <Link
          to="/backoffice/staff"
          className="inline-flex min-h-11 items-center rounded-full border border-field-line bg-chip px-4 text-sm font-bold"
        >
          Staf
        </Link>
      )}
      {outlets.some((o) => o.permissions.includes(PERMISSION.catalogManage)) && (
        <Link
          to="/backoffice/catalog"
          className="inline-flex min-h-11 items-center rounded-full border border-field-line bg-chip px-4 text-sm font-bold"
        >
          Katalog
        </Link>
      )}
      <AccountMenu name={me.data?.user.displayName} email={me.data?.account.email} />
      <Button onClick={logout}>Keluar</Button>
    </>
  );

  return (
    <Shell app="BACKOFFICE" title={me.data?.tenant.name ?? 'Backoffice'} actions={actions}>
      <section className="glass-panel mx-auto mt-2 flex w-full max-w-4xl flex-col gap-2 rounded-[28px] p-5">
        <h2 className="font-display text-xs font-bold tracking-[0.1em] text-ink-dim">
          DASBOR HARI INI
        </h2>
        {me.isError && (
          <p role="alert" className="text-sm font-semibold text-danger">
            {commonErrorText(me.error)}
          </p>
        )}
        {me.data?.tenant.status === 'suspended' && (
          <p role="status" className="text-sm font-semibold">
            Langganan brand ini ditangguhkan: backoffice hanya bisa dilihat.
          </p>
        )}
        {me.data && (
          <p className="text-sm text-ink-dim">
            {outlet
              ? `Belum ada data hari ini untuk ${outlet.name}.`
              : 'Akun ini belum ditugaskan ke outlet mana pun.'}
          </p>
        )}
      </section>
    </Shell>
  );
}
