import { useId } from 'react';

import { Button } from '../../components/button';
import { ApiFailure } from '../../lib/api';
import { cn } from '../../lib/cn';
import { commonErrorText } from '../../lib/error-text';

// Komponen isian bersama bagian setelan outlet (CORE_POS-005 kerangka). Semua target sentuh ≥44 px; dinonaktifkan
// lewat `<fieldset disabled>` milik bagian (hanya-baca).

/** Pilihan tunggal bergaya segmen (prototipe `mode-segmented`), `role=radiogroup`. */
export function Choice<T extends string | number | boolean>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-bold">{label}</span>
      <div
        role="radiogroup"
        aria-label={label}
        className="grid auto-cols-fr grid-flow-col gap-1 rounded-full bg-field p-1"
      >
        {options.map(([v, text]) => (
          <button
            key={String(v)}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => {
              onChange(v);
            }}
            className={cn(
              'min-h-11 rounded-full px-3 text-sm font-bold text-ink-dim disabled:opacity-60',
              value === v && 'bg-card text-ink shadow-sm',
            )}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Isian angka pendek ber-satuan (`%`, `menit`); teks disimpan apa adanya, validasi oleh bagian pemiliknya. */
export function NumberField(props: {
  label: string;
  value: string;
  suffix: string;
  error: string | null;
  help?: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  const note = props.error ?? props.help;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-bold">
        {props.label}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          value={props.value}
          aria-invalid={props.error !== null}
          aria-describedby={note ? `${id}-note` : undefined}
          onChange={(e) => {
            props.onChange(e.target.value);
          }}
          className="min-h-12 w-28 rounded-2xl border border-field-line bg-field px-3 text-base font-bold aria-invalid:border-danger disabled:opacity-60"
        />
        <span className="font-bold text-ink-dim">{props.suffix}</span>
      </div>
      {note && (
        <p
          id={`${id}-note`}
          className={cn('text-xs', props.error ? 'font-semibold text-danger' : 'text-ink-dim')}
        >
          {note}
        </p>
      )}
    </div>
  );
}

/** Pesan 409 `VERSION_CONFLICT` (kunci optimistik setelan, CORE_POS-005) yang sama di semua bagian. */
export const VERSION_CONFLICT_TEXT = 'Setelan diubah orang lain, muat ulang.';

/**
 * Tombol Simpan milik satu bagian + hasilnya: `saved` (teks konfirmasi), galat umum, atau 409 dengan tombol
 * "Muat ulang" (bagian membuang isian lalu mengambil ulang dari server).
 */
export function SaveBar(props: {
  disabled: boolean;
  pending: boolean;
  saved: string | null;
  error: unknown;
  onSave: () => void;
  onReload: () => void;
}) {
  const conflict = props.error instanceof ApiFailure && props.error.code === 'VERSION_CONFLICT';
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        variant="primary"
        size="lg"
        disabled={props.disabled || props.pending}
        onClick={props.onSave}
      >
        {props.pending ? 'Menyimpan…' : 'Simpan'}
      </Button>
      {props.saved !== null && (
        <p role="status" className="text-sm font-semibold text-accent">
          {props.saved}
        </p>
      )}
      {props.error !== null && (
        <p role="alert" className="text-sm font-semibold text-danger">
          {conflict ? VERSION_CONFLICT_TEXT : commonErrorText(props.error)}
        </p>
      )}
      {conflict && <Button onClick={props.onReload}>Muat ulang</Button>}
    </div>
  );
}
