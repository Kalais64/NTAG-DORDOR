import { useId, useRef } from 'react';

import { Button } from '../../components/button';
import { ApiFailure } from '../../lib/api';
import { cn } from '../../lib/cn';
import { commonErrorText } from '../../lib/error-text';

// Komponen isian bersama bagian setelan outlet (CORE_POS-005 kerangka). Semua target sentuh ≥44 px; dinonaktifkan
// lewat `<fieldset disabled>` milik bagian (hanya-baca).

/** Tombol → langkah pilihan (pola WAI-ARIA radio group: panah berputar, Home/End ke ujung). */
const STEP: Partial<Record<string, (i: number, n: number) => number>> = {
  ArrowRight: (i, n) => (i + 1) % n,
  ArrowDown: (i, n) => (i + 1) % n,
  ArrowLeft: (i, n) => (i - 1 + n) % n,
  ArrowUp: (i, n) => (i - 1 + n) % n,
  Home: () => 0,
  End: (_, n) => n - 1,
};

/**
 * Pilihan tunggal bergaya segmen (prototipe `mode-segmented`), `role=radiogroup` dengan roving tabindex: hanya
 * pilihan aktif yang masuk urutan Tab; panah memindah fokus sekaligus memilih (WAI-ARIA APG "Radio Group").
 */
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
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const active = Math.max(
    0,
    options.findIndex(([v]) => v === value),
  );
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-bold">{label}</span>
      <div
        role="radiogroup"
        aria-label={label}
        className="grid auto-cols-fr grid-flow-col gap-1 rounded-full bg-field p-1"
      >
        {options.map(([v, text], i) => (
          <button
            key={String(v)}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={value === v}
            tabIndex={i === active ? 0 : -1}
            onClick={() => {
              onChange(v);
            }}
            onKeyDown={(e) => {
              const to = STEP[e.key]?.(i, options.length);
              const next = to === undefined ? undefined : options[to];
              if (to === undefined || !next) return;
              e.preventDefault();
              refs.current[to]?.focus();
              onChange(next[0]);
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

/** Sakelar on/off (`role=switch`, target sentuh ≥44 px). Dinonaktifkan juga oleh `<fieldset disabled>`. */
export function Switch(props: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      disabled={props.disabled}
      onClick={() => {
        props.onChange(!props.checked);
      }}
      className={cn(
        'inline-flex min-h-11 min-w-11 items-center gap-3 rounded-full px-1 text-left text-sm font-bold text-ink disabled:cursor-not-allowed disabled:opacity-60',
        props.className,
      )}
    >
      <span>{props.label}</span>
      <span
        aria-hidden="true"
        className={cn(
          'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border border-field-line transition-colors duration-200 ease-glass',
          props.checked ? 'border-accent bg-accent' : 'bg-field',
        )}
      >
        <span
          className={cn(
            'size-5 rounded-full shadow-sm transition-transform duration-200 ease-glass',
            props.checked ? 'translate-x-6 bg-on-primary' : 'translate-x-0.5 bg-card',
          )}
        />
      </span>
    </button>
  );
}

/** Pesan 409 `VERSION_CONFLICT` (kunci optimistik setelan, CORE_POS-005) yang sama di semua bagian. */
export const VERSION_CONFLICT_TEXT = 'Setelan diubah orang lain, muat ulang.';

/**
 * Tombol Simpan milik satu bagian + hasilnya: `saved` (teks konfirmasi), galat umum (atau pemeta galat khusus
 * bagian lewat `errorText`), atau 409 dengan tombol "Muat ulang".
 */
export function SaveBar(props: {
  disabled: boolean;
  pending: boolean;
  saved: string | null;
  error: unknown;
  saveLabel?: string;
  errorText?: (e: unknown) => string;
  onSave: () => void;
  onReload: () => void;
}) {
  const conflict = props.error instanceof ApiFailure && props.error.code === 'VERSION_CONFLICT';
  const formatError = props.errorText ?? commonErrorText;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        variant="primary"
        size="lg"
        disabled={props.disabled || props.pending}
        onClick={props.onSave}
      >
        {props.pending ? 'Menyimpan…' : (props.saveLabel ?? 'Simpan')}
      </Button>
      {props.saved !== null && (
        <p role="status" className="text-sm font-semibold text-accent">
          {props.saved}
        </p>
      )}
      {props.error !== null && (
        <p role="alert" className="text-sm font-semibold text-danger">
          {conflict ? VERSION_CONFLICT_TEXT : formatError(props.error)}
        </p>
      )}
      {conflict && <Button onClick={props.onReload}>Muat ulang</Button>}
    </div>
  );
}
