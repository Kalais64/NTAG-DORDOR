import {
  isWeakPin,
  STAFF_MAX_OUTLETS,
  StaffDisplayNameSchema,
  StaffOutletsSchema,
  StaffPinSchema,
  type Staff,
  type StaffOutlets,
  type SystemRoleCode,
  type UpdateStaffRequest,
} from '@seduhin/contracts';
import { useId, useState, type ReactNode } from 'react';

import { FormDialog } from '../../components/form-dialog';
import { assignableRoles, isOwnerActor, ROLE_LABEL, useStaffWrite, type Actor } from './staff-api';

const INPUT =
  'min-h-12 w-full rounded-2xl border border-field-line bg-field px-3 text-base aria-invalid:border-danger';

/** Label + isian + galat tertaut (`aria-describedby`). */
function Field(props: {
  label: string;
  error?: string | null;
  children: (a: { id: string; 'aria-invalid': boolean; 'aria-describedby': string }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-bold">
        {props.label}
      </label>
      {props.children({ id, 'aria-invalid': !!props.error, 'aria-describedby': `${id}-e` })}
      <p id={`${id}-e`} className="text-xs font-semibold text-danger empty:hidden">
        {props.error}
      </p>
    </div>
  );
}

/** Validasi PIN di klien (6 angka, tidak lemah, konfirmasi sama); server tetap memeriksa ulang (422 `PIN_WEAK`). */
export function pinError(pin: string, confirm: string, required: boolean): string | null {
  if (!pin && !confirm) return required ? 'Isi PIN 6 angka.' : null;
  if (!StaffPinSchema.safeParse(pin).success) return 'PIN harus 6 angka.';
  if (isWeakPin(pin)) return 'PIN terlalu mudah ditebak (angka sama semua atau berurutan).';
  return pin === confirm ? null : 'Konfirmasi PIN tidak sama.';
}

/** Dua isian PIN tersamar (papan angka di tablet/HP). */
function PinFields(props: {
  value: [string, string];
  onChange: (v: [string, string]) => void;
  error: string | null;
}) {
  const [pin, confirm] = props.value;
  const input = (label: string, value: string, set: (v: string) => void, error?: string | null) => (
    <Field label={label} error={error}>
      {(a) => (
        <input
          {...a}
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          maxLength={6}
          value={value}
          onChange={(e) => {
            set(e.target.value.replace(/\D/g, ''));
          }}
          className={`${INPUT} font-display tracking-[0.4em]`}
        />
      )}
    </Field>
  );
  return (
    <>
      {input('PIN (6 angka)', pin, (v) => {
        props.onChange([v, confirm]);
      })}
      {input(
        'Ulangi PIN',
        confirm,
        (v) => {
          props.onChange([pin, v]);
        },
        props.error,
      )}
    </>
  );
}

const sameOutlets = (a: StaffOutlets, b: StaffOutlets) =>
  a === 'all' || b === 'all' ? a === b : a.length === b.length && a.every((id) => b.includes(id));

/**
 * Form tambah/ubah staf. Peran dibatasi pangkat aktor, outlet dibatasi outlet tempat aktor memegang `iam.staff.manage`
 * ("Semua outlet" hanya Owner). Diri sendiri: hanya nama tampilan. Ubah = hanya field yang berubah (PATCH).
 */
export function StaffForm({
  actor,
  staff,
  onClose,
}: {
  actor: Actor;
  staff?: Staff;
  onClose: () => void;
}) {
  const self = staff?.id === actor.id;
  const roles = assignableRoles(actor);
  const [name, setName] = useState(staff?.displayName ?? '');
  const [role, setRole] = useState<SystemRoleCode>(staff?.roleCode ?? 'kasir');
  const [outlets, setOutlets] = useState<StaffOutlets>(
    staff?.outlets ?? actor.outlets.slice(0, 1).map((o) => o.id),
  );
  const [pin, setPin] = useState<[string, string]>(['', '']);
  const [tried, setTried] = useState(false);
  const { submit, ...write } = useStaffWrite(onClose);

  // Staf tanpa penugasan boleh diganti namanya saja: outlet hanya diperiksa bila berubah.
  const outletsChanged = !staff || !sameOutlets(outlets, staff.outlets);
  const errors = {
    name: StaffDisplayNameSchema.safeParse(name).success ? null : 'Isi nama 1–40 huruf.',
    outlets:
      !outletsChanged || StaffOutletsSchema.safeParse(outlets).success
        ? null
        : `Pilih 1–${String(STAFF_MAX_OUTLETS)} outlet.`,
    pin: staff ? null : pinError(...pin, false),
  };
  const toggle = (id: string) => {
    const cur = outlets === 'all' ? [] : outlets;
    setOutlets(cur.includes(id) ? cur.filter((o) => o !== id) : [...cur, id]);
  };

  const onSubmit = () => {
    setTried(true);
    if (errors.name ?? errors.outlets ?? errors.pin) return;
    const displayName = name.trim();
    if (!staff) {
      submit({
        kind: 'create',
        body: { displayName, roleCode: role, outlets, ...(pin[0] && { pin: pin[0] }) },
      });
      return;
    }
    const body: UpdateStaffRequest = {};
    if (displayName !== staff.displayName) body.displayName = displayName;
    if (!self && role !== staff.roleCode) body.roleCode = role;
    if (!self && outletsChanged) body.outlets = outlets;
    if (Object.keys(body).length === 0) onClose();
    else submit({ kind: 'update', id: staff.id, body });
  };

  const show = (k: keyof typeof errors) => (tried ? errors[k] : null);
  return (
    <FormDialog
      {...write}
      title={staff ? `Ubah ${staff.displayName}` : 'Tambah staf'}
      submitLabel="Simpan"
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <Field label="Nama tampilan" error={show('name')}>
        {(a) => (
          <input
            {...a}
            value={name}
            maxLength={40}
            onChange={(e) => {
              setName(e.target.value);
            }}
            className={INPUT}
          />
        )}
      </Field>
      {!self && (
        <Field label="Peran">
          {(a) => (
            // WebKit mengabaikan min-height pada select bawaan (25 px di iPad) → `appearance-none` + panah sendiri.
            <span className="relative">
              <select
                {...a}
                value={role}
                onChange={(e) => {
                  setRole(e.target.value as SystemRoleCode);
                }}
                className={`${INPUT} appearance-none pr-10`}
              >
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
              <span aria-hidden="true" className="pointer-events-none absolute top-3 right-4">
                ▾
              </span>
            </span>
          )}
        </Field>
      )}
      {!self && (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-bold">Outlet</legend>
          {isOwnerActor(actor) && (
            <Check
              label="Semua outlet"
              checked={outlets === 'all'}
              onChange={() => {
                setOutlets(outlets === 'all' ? [] : 'all');
              }}
            />
          )}
          {actor.outlets.map((o) => (
            <Check
              key={o.id}
              label={`${o.name} · ${o.code}`}
              checked={outlets !== 'all' && outlets.includes(o.id)}
              disabled={outlets === 'all'}
              onChange={() => {
                toggle(o.id);
              }}
            />
          ))}
          {show('outlets') && (
            <p className="text-xs font-semibold text-danger">{show('outlets')}</p>
          )}
        </fieldset>
      )}
      {!staff && (
        <>
          <PinFields value={pin} onChange={setPin} error={show('pin')} />
          <p className="text-xs text-ink-dim">
            PIN boleh diisi nanti; tanpa PIN belum bisa login kasir.
          </p>
        </>
      )}
    </FormDialog>
  );
}

function Check(props: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  return (
    <label className="flex min-h-11 items-center gap-3 rounded-2xl bg-field px-3 font-semibold has-disabled:opacity-50">
      <input
        type="checkbox"
        className="size-5 accent-accent"
        checked={props.checked}
        disabled={props.disabled}
        onChange={props.onChange}
      />
      {props.label}
    </label>
  );
}

/** Atur/reset PIN (PUT): membuka kunci/blokir dan mencabut sesi PIN staf itu di server. */
export function PinDialog({ staff, onClose }: { staff: Staff; onClose: () => void }) {
  const [pin, setPin] = useState<[string, string]>(['', '']);
  const [tried, setTried] = useState(false);
  const { submit, ...write } = useStaffWrite(onClose);
  const error = pinError(...pin, true);
  const onSubmit = () => {
    setTried(true);
    if (!error) submit({ kind: 'pin', id: staff.id, pin: pin[0] });
  };
  return (
    <FormDialog
      {...write}
      title={`PIN ${staff.displayName}`}
      submitLabel="Simpan PIN"
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <p className="text-sm text-ink-dim">
        PIN baru langsung berlaku; kunci/blokir dibuka dan sesi PIN lama {staff.displayName}{' '}
        berakhir.
      </p>
      <PinFields value={pin} onChange={setPin} error={tried ? error : null} />
    </FormDialog>
  );
}
