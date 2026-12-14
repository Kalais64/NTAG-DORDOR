import type { Staff } from '@seduhin/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';

import { Button } from '../../components/button';
import { FormDialog } from '../../components/form-dialog';
import { Shell } from '../../components/shell';
import { PinBadge } from '../auth/pin-status';
import { boMeQuery } from '../backoffice-auth/backoffice-home';
import { Notice } from '../outlet-settings/settings-page';
import {
  actorOf,
  canManage,
  ROLE_LABEL,
  staffErrorText,
  staffQuery,
  useStaffWrite,
  type Actor,
} from './staff-api';

/** `/backoffice/staff` (CORE_IAM-007 AC5): daftar staf yang boleh dilihat aktor + nonaktifkan/aktifkan. */
export function StaffPage() {
  const me = useQuery(boMeQuery);
  const actor = me.data && actorOf(me.data);
  const list = useQuery({ ...staffQuery, enabled: !!actor?.outlets.length });
  const [open, setOpen] = useState<Staff | null>(null);
  const close = () => {
    setOpen(null);
  };

  let body: ReactNode;
  if (me.isPending) body = <Notice>Memuat staf…</Notice>;
  else if (me.isLoadingError || list.isLoadingError) {
    const failed = me.isLoadingError ? me : list;
    body = (
      <>
        <Notice alert>{staffErrorText(failed.error)}</Notice>
        <Button className="mx-auto mt-3" onClick={() => void failed.refetch()}>
          Coba lagi
        </Button>
      </>
    );
  } else if (!actor?.outlets.length)
    body = (
      <Notice alert>Akun ini tidak punya izin mengelola staf. Minta Owner menambahkannya.</Notice>
    );
  else if (!list.data) body = <Notice>Memuat staf…</Notice>;
  else
    body = (
      <ul className="glass-panel mx-auto mt-2 grid w-full max-w-4xl gap-2 rounded-[28px] p-4">
        {list.data.staff.map((s) => (
          <StaffRow key={s.id} s={s} actor={actor} onOpen={setOpen} />
        ))}
      </ul>
    );

  const actions = (
    <Link
      to="/backoffice"
      className="inline-flex min-h-11 items-center rounded-full px-4 text-sm font-bold text-ink-dim hover:bg-field"
    >
      Dasbor
    </Link>
  );

  return (
    <Shell app="BACKOFFICE" title="Staf" actions={actions}>
      {body}
      {open && <StatusDialog staff={open} onClose={close} />}
    </Shell>
  );
}

/** Nama outlet dalam wewenang aktor; sisanya hanya jumlah (nama outlet lain tidak dikirim ke Manager). */
function outletText(s: Staff, actor: Actor) {
  if (s.outlets === 'all') return 'Semua outlet';
  const ids = s.outlets;
  const known = actor.outlets.filter((o) => ids.includes(o.id)).map((o) => o.name);
  const rest = ids.length - known.length;
  return (
    [...known, ...(rest > 0 ? [`${String(rest)} outlet lain`] : [])].join(', ') || 'Tanpa outlet'
  );
}

function StaffRow({ s, actor, onOpen }: { s: Staff; actor: Actor; onOpen: (s: Staff) => void }) {
  const self = s.id === actor.id;
  const disabled = s.status === 'disabled';
  const statusVerb = disabled ? 'Aktifkan' : 'Nonaktifkan';
  return (
    <li
      aria-label={s.displayName}
      className="flex flex-wrap items-center gap-3 rounded-2xl border border-field-line bg-card p-3"
    >
      <span className="bg-badge flex size-11 shrink-0 items-center justify-center rounded-xl font-display font-bold">
        {s.displayName.charAt(0)}
      </span>
      <div className="min-w-0 flex-1">
        <p className={disabled ? 'font-bold text-ink-dim line-through' : 'font-bold'}>
          {s.displayName}
          {self && ' (Anda)'}
        </p>
        <p className="text-xs font-semibold text-ink-dim">
          {ROLE_LABEL[s.roleCode]} · {outletText(s, actor)}
          {disabled && ' · Nonaktif'}
          {s.pinStatus === 'normal' && (s.hasPin ? ' · PIN normal' : ' · Belum ada PIN')}
        </p>
      </div>
      <PinBadge status={s.pinStatus} />
      {!self && canManage(actor, s) && (
        <Button
          variant="ghost"
          aria-label={`${statusVerb} ${s.displayName}`}
          onClick={() => {
            onOpen(s);
          }}
        >
          {statusVerb}
        </Button>
      )}
    </li>
  );
}

/** Konfirmasi nonaktifkan (semua sesi staf itu dicabut server) / aktifkan lagi. */
function StatusDialog({ staff, onClose }: { staff: Staff; onClose: () => void }) {
  const { submit, ...write } = useStaffWrite(onClose);
  const disable = staff.status === 'active';
  const verb = disable ? 'Nonaktifkan' : 'Aktifkan';
  return (
    <FormDialog
      {...write}
      title={`${verb} ${staff.displayName}?`}
      submitLabel={verb}
      onClose={onClose}
      onSubmit={() => {
        const status = disable ? 'disabled' : 'active';
        submit({ kind: 'update', id: staff.id, body: { status } });
      }}
    >
      <p className="text-sm">
        {disable
          ? `${staff.displayName} langsung keluar dari semua perangkat dan namanya hilang dari layar PIN kasir.`
          : `${staff.displayName} bisa login PIN lagi; sesi lama tidak dipulihkan.`}
      </p>
    </FormDialog>
  );
}
