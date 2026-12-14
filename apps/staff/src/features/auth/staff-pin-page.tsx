import {
  PERMISSION,
  PinUnlockRequestSchema,
  PinUnlockResponseSchema,
  type StaffListResponse,
} from '@seduhin/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type SyntheticEvent } from 'react';

import { Button } from '../../components/button';
import { Shell } from '../../components/shell';
import { api, ApiFailure, bearerAuth } from '../../lib/api';
import { commonErrorText } from '../../lib/error-text';
import { useSession } from '../../lib/session';
import { effectivePinStatus, PinBadge, pinStatusText } from './pin-status';
import { useDevice } from './use-device';
import { staffQuery } from './use-outlet';

type Staff = StaffListResponse['staff'][number];

function unlockErrorText(e: unknown): string {
  const code = e instanceof ApiFailure ? e.code : null;
  // Teks UI dari story CORE_IAM-002 §Sketsa kontrak (sama dengan pesan backend).
  if (code === 'ROLE_HIERARCHY') return 'Peran staf ini setara atau di atas peran Anda.';
  if (code === 'USER_NOT_IN_OUTLET') return 'Staf ini tidak terdaftar di outlet ini.';
  if (code === 'FORBIDDEN') return 'Akun ini tidak punya izin membuka PIN staf ini.';
  return commonErrorText(e);
}

/**
 * Menu Staf (CORE_IAM-002 AC6): status PIN staf outlet + buka kunci oleh pemegang `iam.pin.unlock`, dengan alasan.
 * Server tetap memutuskan (hierarki peran, outlet); daftar diambil ulang setelah buka kunci.
 */
export function StaffPinPage() {
  const device = useDevice().data;
  const user = useSession()?.user;
  const canUnlock = user?.permissions.includes(PERMISSION.iamPinUnlock) ?? false;
  const staff = useQuery({ ...staffQuery(device), refetchOnMount: 'always' });
  const [openId, setOpenId] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  return (
    <Shell title="Staf outlet">
      <section
        className="glass-panel mx-auto mt-2 flex w-full max-w-2xl flex-col gap-3 rounded-[28px] p-4"
        aria-label="Status PIN staf"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-xs font-bold tracking-[0.1em] text-ink-dim">
            STATUS PIN STAF
          </h2>
          <Link
            to="/pos"
            className="inline-flex min-h-11 items-center rounded-full border border-field-line bg-chip px-4 text-sm font-bold"
          >
            Kembali ke kasir
          </Link>
        </div>
        {!canUnlock && (
          <p className="text-sm font-semibold text-ink-dim">
            Akun ini tidak punya izin membuka PIN staf.
          </p>
        )}
        <p role="status" className="min-h-5 text-sm font-semibold text-accent">
          {done}
        </p>
        {staff.isError && (
          <p role="alert" className="text-sm font-semibold text-danger">
            {commonErrorText(staff.error)}
          </p>
        )}
        <ul className="grid gap-2">
          {staff.data?.staff.map((s) => (
            <StaffRow
              key={s.id}
              staff={s}
              timezone={staff.data.outlet.timezone}
              canUnlock={canUnlock && s.id !== user?.id}
              open={openId === s.id}
              onOpen={(open) => {
                setOpenId(open ? s.id : null);
                setDone(null);
              }}
              onUnlocked={() => {
                setOpenId(null);
                setDone(`PIN ${s.displayName} sudah dibuka.`);
              }}
            />
          ))}
        </ul>
      </section>
    </Shell>
  );
}

function StaffRow(props: {
  staff: Staff;
  timezone: StaffListResponse['outlet']['timezone'];
  canUnlock: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
  onUnlocked: () => void;
}) {
  const { staff: s, open } = props;
  const status = effectivePinStatus(s);
  return (
    <li className="flex flex-col gap-2 rounded-2xl border border-field-line bg-card p-3">
      <div className="flex min-h-11 items-center gap-3">
        <span className="bg-badge flex size-9 shrink-0 items-center justify-center rounded-xl font-display font-bold">
          {s.displayName.charAt(0)}
        </span>
        <div className="min-w-0">
          <p className="font-bold">{s.displayName}</p>
          <p className="text-xs font-semibold text-ink-dim">
            {pinStatusText(s, props.timezone) ?? 'PIN normal'}
          </p>
        </div>
        <PinBadge status={status} />
        {props.canUnlock && status !== 'normal' && !open && (
          <Button
            variant="primary"
            aria-label={`Buka kunci PIN ${s.displayName}`}
            onClick={() => {
              props.onOpen(true);
            }}
          >
            Buka kunci
          </Button>
        )}
      </div>
      {open && (
        <UnlockForm
          staff={s}
          onCancel={() => {
            props.onOpen(false);
          }}
          onUnlocked={props.onUnlocked}
        />
      )}
    </li>
  );
}

function UnlockForm(props: { staff: Staff; onCancel: () => void; onUnlocked: () => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const valid = PinUnlockRequestSchema.safeParse({ reason }).success;
  const unlock = useMutation({
    mutationFn: () =>
      api(`/iam/users/${props.staff.id}/pin-unlock`, {
        method: 'POST',
        auth: bearerAuth(),
        body: PinUnlockRequestSchema.encode({ reason }),
        schema: PinUnlockResponseSchema,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['staff'] });
      props.onUnlocked();
    },
  });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (valid && !unlock.isPending) unlock.mutate();
  };
  const fieldId = `unlock-reason-${props.staff.id}`;
  return (
    <form className="flex flex-col gap-2" onSubmit={submit} noValidate>
      <label htmlFor={fieldId} className="text-sm font-bold">
        Alasan buka kunci PIN {props.staff.displayName}
      </label>
      <input
        id={fieldId}
        maxLength={200}
        autoComplete="off"
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
          unlock.reset();
        }}
        placeholder="Mis. staf lupa PIN, sudah dicek langsung"
        className="min-h-12 rounded-2xl border border-field-line bg-field px-3 text-base"
      />
      <p className="text-xs text-ink-dim">3–200 karakter, tercatat di log audit.</p>
      {unlock.isError && (
        <p role="alert" className="text-sm font-semibold text-danger">
          {unlockErrorText(unlock.error)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={props.onCancel}>
          Batal
        </Button>
        <Button type="submit" variant="primary" disabled={!valid || unlock.isPending}>
          {unlock.isPending ? 'Membuka…' : 'Buka kunci'}
        </Button>
      </div>
    </form>
  );
}
