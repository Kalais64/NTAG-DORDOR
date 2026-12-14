import { PERMISSION } from '@seduhin/contracts';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';

import { lockSession } from '../features/auth/pin-session';
import { useRealtimeDown } from '../features/realtime/realtime-sync';
import { tzLabel, useOutlet } from '../features/auth/use-outlet';
import { cn } from '../lib/cn';
import { useOnline } from '../lib/online';
import { useSession } from '../lib/session';
import { Button } from './button';

const THEME_KEY = 'seduhin.theme';

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  const toggle = () => {
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem(THEME_KEY, next);
    setDark(!dark);
  };
  return (
    <Button onClick={toggle} aria-pressed={dark} aria-label="Ganti tema">
      {dark ? 'Gelap' : 'Terang'}
    </Button>
  );
}

const CupIcon = () => (
  <svg viewBox="0 0 24 24" className="size-[62%]" aria-hidden="true">
    <path
      d="M5 9.5h11.5v5.2a5.8 5.8 0 0 1-5.8 5.8h-.1A5.8 5.8 0 0 1 4.8 14.7V9.5Z"
      fill="currentColor"
      fillOpacity="0.2"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinejoin="round"
    />
    <path
      d="M16.5 10.8h1.8a2.5 2.5 0 0 1 0 5h-2M8.4 6.4c0-1.3 1.1-1.9 1.1-3.2M12.2 6.4c0-1.3 1.1-1.9 1.1-3.2M3.5 20.5h14.5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
    />
  </svg>
);

/**
 * Kerangka layar POS: header kaca (merek, status koneksi, staf aktif, tema) + konten. `fill`: di tablet (≥681px)
 * tinggi = layar dan halaman tidak menggulir; konten mengatur area gulirnya sendiri (layar kasir).
 * `app="BACKOFFICE"` (CORE_IAM-005): tanpa outlet perangkat dan tombol Kunci PIN; aksi header dari `actions`.
 */
export function Shell({
  title,
  fill = false,
  app = 'POS',
  actions,
  children,
}: {
  title: string;
  fill?: boolean;
  app?: 'POS' | 'BACKOFFICE';
  actions?: ReactNode;
  children: ReactNode;
}) {
  const pos = app === 'POS';
  const online = useOnline();
  const realtimeDown = useRealtimeDown();
  const net = !online ? 'OFFLINE' : realtimeDown ? 'ONLINE · REALTIME TERPUTUS' : 'ONLINE';
  // Prototipe `pos.js` (`is-fallback`): titik amber setiap kali sambungan ke server tidak utuh, bukan hanya offline.
  const degraded = !online || realtimeDown;
  const pinUser = useSession()?.user;
  const deviceOutlet = useOutlet();
  const [user, outlet] = pos ? [pinUser, deviceOutlet] : [undefined, undefined];
  return (
    <div
      className={cn(
        'mx-auto flex min-h-dvh max-w-[1560px] flex-col gap-3.5 px-3 pt-[max(12px,env(safe-area-inset-top))] pb-6 sm:px-5',
        fill && 'min-[681px]:h-dvh min-[681px]:pb-[max(12px,env(safe-area-inset-bottom))]',
      )}
    >
      <header className="glass-panel relative z-20 flex flex-wrap items-center justify-between gap-2.5 rounded-[26px] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="bg-badge flex size-11 shrink-0 items-center justify-center rounded-[15px]">
            <CupIcon />
          </div>
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 font-display text-[10px] font-bold tracking-[0.11em] text-accent">
              <span
                className={cn('size-2 rounded-full', degraded ? 'bg-amber' : 'bg-accent')}
                data-net={degraded ? 'degraded' : 'ok'}
                aria-hidden="true"
              />
              <span role="status">
                SEDUHIN {app} · {net}
              </span>
            </p>
            <h1 className="text-base font-bold tracking-wide wrap-break-word uppercase">{title}</h1>
            {outlet && (
              <p className="text-xs font-semibold text-ink-dim" aria-label="Outlet">
                {outlet.name} · {outlet.code} · {tzLabel(outlet.timezone)}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {actions}
          {user?.permissions.includes(PERMISSION.iamPinUnlock) && (
            <Link
              to="/pos/staff"
              className="inline-flex min-h-11 items-center rounded-full border border-field-line bg-chip px-4 text-sm font-bold"
            >
              Staf
            </Link>
          )}
          <ThemeToggle />
          {user && (
            <Button
              onClick={() => {
                void lockSession();
              }}
              aria-label={`Kunci layar (${user.displayName})`}
            >
              {user.displayName} · Kunci
            </Button>
          )}
        </div>
      </header>
      <main className={cn('flex flex-1 flex-col', fill && 'min-h-0')}>{children}</main>
    </div>
  );
}
