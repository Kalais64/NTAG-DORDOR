import { OpenShiftRequestSchema, PERMISSION, ShiftSchema } from '@seduhin/contracts';
import { formatRupiah } from '@seduhin/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Navigate, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';

import { Button } from '../../components/button';
import { Keypad, type KeypadKey } from '../../components/keypad';
import { Shell } from '../../components/shell';
import { api, ApiFailure, bearerAuth, NetworkFailure } from '../../lib/api';
import { commonErrorText, isOutletNotReady } from '../../lib/error-text';
import { useOnline } from '../../lib/online';
import { useSession } from '../../lib/session';
import { uuidv7 } from '../../lib/uuidv7';
import { SHIFT_KEY, useCurrentShift } from './use-current-shift';

const MAX_DIGITS = 9;
const FORBIDDEN_TEXT = 'Akun ini tidak punya izin membuka shift.';

function errorText(e: unknown): string {
  if (e instanceof NetworkFailure) return 'Butuh koneksi. Coba lagi.';
  const code = e instanceof ApiFailure ? e.error?.code : undefined;
  if (code === 'FORBIDDEN') return FORBIDDEN_TEXT;
  if (code === 'SHIFT_ALREADY_OPEN') return 'Shift sudah terbuka di perangkat ini. Memuat ulang…';
  if (code === 'ID_UNAVAILABLE') return 'Shift belum terbuka. Ketuk Buka Shift sekali lagi.';
  return commonErrorText(e);
}

export function OpenShiftPage() {
  const current = useCurrentShift();
  if (current.isPending) return <Shell title="Buka shift">{null}</Shell>;
  if (isOutletNotReady(current.error))
    return (
      <Shell title="Buka shift">
        <p role="alert" className="p-6 text-center font-semibold text-danger">
          {commonErrorText(current.error)}
        </p>
      </Shell>
    );
  if (current.data?.shift) return <Navigate to="/pos" />;
  return <OpenShiftForm defaultFloat={current.data?.defaultOpeningFloat ?? 0n} />;
}

function OpenShiftForm({ defaultFloat }: { defaultFloat: bigint }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const online = useOnline();
  const canOpen = useSession()?.user.permissions.includes(PERMISSION.shiftOpen) ?? false;
  // Satu ID per percobaan: ketuk ganda / kirim ulang tetap satu shift (idempoten di server). ID yang ditolak
  // server (`ID_UNAVAILABLE`, mis. sudah dipakai) diganti ID baru agar ketukan berikutnya tidak 409 terus.
  const [shiftId, setShiftId] = useState(uuidv7);
  /** null = memakai kas awal dari setelan outlet. */
  const [digits, setDigits] = useState<string | null>(null);
  const amount = digits === null ? defaultFloat : BigInt(digits || '0');

  const open = useMutation({
    mutationFn: () =>
      api('/shifts/open', {
        method: 'POST',
        auth: bearerAuth(),
        body: OpenShiftRequestSchema.encode({
          id: shiftId,
          ...(digits !== null && { openingFloat: amount }),
        }),
        schema: ShiftSchema,
      }),
    onSuccess: async (shift) => {
      queryClient.setQueryData(SHIFT_KEY, { shift, defaultOpeningFloat: defaultFloat });
      await navigate({ to: '/pos' });
    },
    onError: async (e) => {
      if (e instanceof ApiFailure && e.error?.code === 'ID_UNAVAILABLE') setShiftId(uuidv7());
      if (e instanceof ApiFailure && e.error?.code === 'SHIFT_ALREADY_OPEN') {
        await queryClient.invalidateQueries({ queryKey: SHIFT_KEY });
      }
    },
  });

  const onKey = (k: KeypadKey) => {
    const base = digits ?? '';
    const next = k === '⌫' ? base.slice(0, -1) : k === 'C' ? '' : (base + k).replace(/^0+/, '');
    setDigits(next.slice(0, MAX_DIGITS));
  };
  const blocked = !online ? 'Butuh koneksi untuk membuka shift.' : !canOpen ? FORBIDDEN_TEXT : null;

  return (
    <Shell title="Buka shift">
      <section className="glass-panel mx-auto mt-2 flex w-full max-w-md flex-col gap-4 rounded-[28px] p-5">
        <div className="text-center">
          <p className="font-display text-xs font-bold tracking-[0.1em] text-ink-dim">
            KAS AWAL LACI
          </p>
          <output
            aria-label="Kas awal"
            className="mt-1 block font-display text-5xl font-bold text-accent tabular-nums"
          >
            {formatRupiah(amount)}
          </output>
          <p className="mt-1 min-h-11 text-sm text-ink-dim">
            {digits === null ? (
              'Terisi dari setelan outlet. Ketik untuk mengubah.'
            ) : (
              <Button
                variant="ghost"
                onClick={() => {
                  setDigits(null);
                }}
              >
                Pakai setelan ({formatRupiah(defaultFloat)})
              </Button>
            )}
          </p>
        </div>
        <Keypad extraKey="000" onKey={onKey} label="Keypad nominal" disabled={open.isPending} />
        <p role="alert" className="min-h-5 text-center text-sm font-semibold text-danger">
          {blocked ?? (open.isError ? errorText(open.error) : '')}
        </p>
        <Button
          variant="primary"
          size="lg"
          disabled={blocked !== null || open.isPending}
          onClick={() => {
            open.mutate();
          }}
        >
          {open.isPending ? 'Membuka…' : 'Buka Shift'}
        </Button>
      </section>
    </Shell>
  );
}
