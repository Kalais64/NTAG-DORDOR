import {
  PinLoginRequestSchema,
  PinLoginResponseSchema,
  type OutletTimezone,
  type PinLoginRequest,
} from '@seduhin/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Navigate, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';

import { Keypad, type KeypadKey } from '../../components/keypad';
import { Shell } from '../../components/shell';
import { api, ApiFailure, NetworkFailure } from '../../lib/api';
import { cn } from '../../lib/cn';
import type { DeviceRow } from '../../lib/device';
import { commonErrorText } from '../../lib/error-text';
import { DEV_DEVICE_ENABLED } from '../../lib/flags';
import { session } from '../../lib/session';
import { useDevice } from './use-device';
import { startSession } from './pin-session';
import { formatOutletTime, staffQuery } from './use-outlet';

/** Pesan galat login dari `code` (bukan `message` server); jam buka kunci dalam zona waktu outlet. */
export function loginErrorText(e: unknown, tz: OutletTimezone = 'Asia/Jakarta'): string {
  if (e instanceof NetworkFailure) return 'Butuh koneksi. Periksa internet lalu coba lagi.';
  const err = e instanceof ApiFailure ? e.error : null;
  if (err?.code === 'INVALID_CREDENTIALS')
    return `PIN salah. Sisa percobaan: ${String(err.details.attemptsLeft)}.`;
  if (err?.code === 'PIN_LOCKED')
    return `PIN terkunci. Coba lagi pukul ${formatOutletTime(err.details.lockedUntil, tz)}.`;
  if (err?.code === 'USER_NOT_IN_OUTLET') return 'Staf ini tidak terdaftar di outlet ini.';
  return commonErrorText(e);
}

export function LoginPage() {
  const device = useDevice();
  if (device.isPending) return null;
  if (!device.data)
    return DEV_DEVICE_ENABLED ? (
      <Navigate to="/pos/dev-device" />
    ) : (
      <Shell title="Perangkat belum dipasang">
        <p
          role="alert"
          className="glass-panel mx-auto mt-4 max-w-xl rounded-[28px] p-5 font-semibold"
        >
          Tablet ini belum dipasangkan ke outlet. Hubungi pemilik untuk memasangkannya.
        </p>
      </Shell>
    );
  return <LoginForm device={device.data} />;
}

function LoginForm({ device }: { device: DeviceRow }) {
  const navigate = useNavigate();
  const [userId, setUserId] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  // Dibaca sekali saat layar dibuka: sesi sebelumnya ditolak server (CORE_IAM-003 AC5).
  const [rejected] = useState(() => session.ended() === 'rejected');
  const auth = { device: device.token };

  const staff = useQuery(staffQuery(device));
  const outlet = staff.data?.outlet;
  const login = useMutation({
    mutationFn: (body: PinLoginRequest) =>
      api('/auth/pin', {
        method: 'POST',
        auth,
        body: PinLoginRequestSchema.encode(body),
        schema: PinLoginResponseSchema,
      }),
    onSuccess: async (res) => {
      await startSession(res);
      await navigate({ to: '/pos' });
    },
    onError: (e) => {
      setPin('');
      setMessage(loginErrorText(e, outlet?.timezone));
    },
  });

  const onKey = (k: KeypadKey) => {
    if (userId === null || login.isPending) return;
    const next = k === 'C' ? '' : k === '⌫' ? pin.slice(0, -1) : (pin + k).slice(0, 6);
    setPin(next);
    setMessage(null);
    // Login otomatis setelah digit ke-6 (CORE_IAM-001 AC5).
    if (next.length === 6) login.mutate({ userId, pin: next });
  };
  const selected = staff.data?.staff.find((s) => s.id === userId);

  return (
    <Shell title="Masuk kasir">
      {rejected && (
        <p
          role="status"
          className="glass-panel mx-auto w-full max-w-4xl rounded-[20px] px-4 py-3 text-sm font-semibold"
        >
          Sesi berakhir atau akses staf dicabut. Pilih nama lalu masukkan PIN. Keranjang tetap
          tersimpan.
        </p>
      )}
      <div className="mx-auto mt-2 grid w-full max-w-4xl gap-4 sm:grid-cols-2">
        <section
          className="glass-panel flex flex-col gap-3 rounded-[28px] p-4"
          aria-label="Pilih staf"
        >
          <h2 className="font-display text-xs font-bold tracking-[0.1em] text-ink-dim">
            1 · PILIH NAMA
          </h2>
          {staff.isError && (
            <p role="alert" className="text-sm font-semibold text-danger">
              {loginErrorText(staff.error)}
            </p>
          )}
          <ul className="grid gap-2">
            {staff.data?.staff.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  aria-pressed={s.id === userId}
                  onClick={() => {
                    setUserId(s.id);
                    setPin('');
                    setMessage(null);
                  }}
                  className={cn(
                    'flex min-h-14 w-full items-center gap-3 rounded-2xl border border-field-line bg-card px-3 text-left font-bold',
                    s.id === userId && 'bg-primary border-transparent text-on-primary',
                  )}
                >
                  <span className="bg-badge flex size-9 items-center justify-center rounded-xl font-display">
                    {s.displayName.charAt(0)}
                  </span>
                  {s.displayName}
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="glass-panel flex flex-col gap-4 rounded-[28px] p-4" aria-label="PIN">
          <h2 className="font-display text-xs font-bold tracking-[0.1em] text-ink-dim">
            2 · PIN {selected ? selected.displayName.toUpperCase() : ''}
          </h2>
          <div
            className="flex justify-center gap-3"
            aria-label={`${String(pin.length)} dari 6 digit`}
          >
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <span
                key={i}
                className={cn(
                  'size-4 rounded-full border-2 border-accent',
                  i < pin.length && 'bg-accent',
                )}
              />
            ))}
          </div>
          <p
            role="alert"
            className={cn('min-h-10 text-center text-sm font-semibold', message && 'text-danger')}
          >
            {message ??
              (userId === null ? 'Pilih nama dulu.' : login.isPending ? 'Memeriksa…' : '')}
          </p>
          <Keypad extraKey="C" onKey={onKey} disabled={userId === null} label="Keypad PIN" />
        </section>
      </div>
    </Shell>
  );
}
