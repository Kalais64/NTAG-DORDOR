import { PERMISSION } from '@seduhin/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { Button } from '../../components/button';
import { Shell } from '../../components/shell';
import { commonErrorText } from '../../lib/error-text';
import { boMeQuery } from '../backoffice-auth/backoffice-home';
import { SETTINGS_SECTIONS, type SettingsSection } from './sections/registry';

/** Panel status halaman backoffice (muat, galat, 403). */
export const Notice = ({ children, alert }: { children: ReactNode; alert?: boolean }) => (
  <p
    role={alert ? 'alert' : 'status'}
    className="glass-panel mx-auto mt-2 w-full max-w-4xl rounded-[28px] p-5 text-sm font-semibold"
  >
    {children}
  </p>
);

/**
 * Kerangka halaman setelan outlet (CORE_POS-005): pemilih outlet, status muat/galat, pesan 403, lalu bagian dari
 * registry `sections/` berurutan. Izin baca = `iam.outlet.settings.view` di outlet itu (dari `/bo/me`); izin tulis
 * diputuskan tiap bagian (`canEdit` dari server). `sections` hanya diganti di test.
 */
export function OutletSettingsPage({
  outletId,
  sections = SETTINGS_SECTIONS,
}: {
  outletId: string;
  sections?: readonly SettingsSection[];
}) {
  const me = useQuery(boMeQuery);
  const navigate = useNavigate();
  const outlets = me.data?.outlets ?? [];
  const outlet = outlets.find((o) => o.id === outletId);

  const actions = (
    <>
      <Link
        to="/backoffice"
        className="inline-flex min-h-11 items-center rounded-full px-4 text-sm font-bold text-ink-dim hover:bg-field"
      >
        Dasbor
      </Link>
      {outlets.length > 0 && (
        <select
          aria-label="Outlet"
          value={outlet?.id ?? ''}
          onChange={(e) => {
            void navigate({
              to: '/backoffice/outlets/$outletId/settings',
              params: { outletId: e.target.value },
            });
          }}
          className="min-h-11 rounded-full border border-field-line bg-chip px-4 text-sm font-bold"
        >
          {!outlet && <option value="">Pilih outlet</option>}
          {outlets.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name} · {o.code}
            </option>
          ))}
        </select>
      )}
    </>
  );

  let body: ReactNode;
  if (me.isPending) body = <Notice>Memuat setelan outlet…</Notice>;
  else if (me.isError)
    body = (
      <>
        <Notice alert>{commonErrorText(me.error)}</Notice>
        <Button
          className="mx-auto mt-3"
          onClick={() => {
            void me.refetch();
          }}
        >
          Coba lagi
        </Button>
      </>
    );
  else if (!outlet?.permissions.includes(PERMISSION.iamOutletSettingsView))
    body = (
      <Notice alert>
        Akun ini tidak punya izin melihat setelan outlet ini. Minta Owner menambahkan izinnya.
      </Notice>
    );
  else
    body = (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-3.5">
        {sections.map(({ id, title, Component }) => (
          <section
            key={`${outletId}:${id}`}
            id={`setelan-${id}`}
            aria-labelledby={`setelan-${id}-judul`}
            className="glass-panel flex flex-col gap-4 rounded-[28px] p-5"
          >
            <h2
              id={`setelan-${id}-judul`}
              className="font-display text-xs font-bold tracking-[0.1em] text-ink-dim uppercase"
            >
              {title}
            </h2>
            <Component outletId={outletId} />
          </section>
        ))}
      </div>
    );

  return (
    <Shell
      app="BACKOFFICE"
      title={outlet ? `Setelan ${outlet.name}` : 'Setelan outlet'}
      actions={actions}
    >
      {body}
    </Shell>
  );
}
