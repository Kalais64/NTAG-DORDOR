import type { PasswordRejectReason } from '@seduhin/contracts';
import { useEffect, useId, useMemo, useState, type SyntheticEvent } from 'react';

import { Button } from '../../components/button';
import { cn } from '../../lib/cn';
import { passwordReasonText, usePasswordGuidance, type PasswordErrorView } from './password-policy';

type RuleState = 'idle' | 'ok' | 'fail';
const MARK: Record<RuleState, string> = { idle: '•', ok: '✓', fail: '✕' };
const TONE: Record<RuleState, string> = {
  idle: 'text-ink-dim',
  ok: 'text-accent',
  fail: 'text-danger',
};

function PasswordField(p: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: 'current-password' | 'new-password';
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const toggleText = shown ? 'Sembunyikan' : 'Tampilkan';
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-bold">
        {p.label}
      </label>
      <div className="flex items-stretch gap-2">
        <input
          id={id}
          type={shown ? 'text' : 'password'}
          autoComplete={p.autoComplete}
          autoCapitalize="none"
          spellCheck={false}
          value={p.value}
          onChange={(e) => {
            p.onChange(e.target.value);
          }}
          className="min-h-12 w-full rounded-2xl border border-field-line bg-field px-3 text-base"
        />
        <button
          type="button"
          aria-pressed={shown}
          aria-label={`${toggleText} ${p.label.toLowerCase()}`}
          onClick={() => {
            setShown((v) => !v);
          }}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-2xl border border-field-line bg-chip px-3 text-xs font-bold text-ink"
        >
          {toggleText}
        </button>
      </div>
    </div>
  );
}

interface FormProps {
  mode: 'forced' | 'voluntary';
  identity: readonly string[];
  fixedCurrent?: string;
  intro?: string;
  busy: boolean;
  serverError: PasswordErrorView | null;
  submitLabel: string;
  cancelLabel?: string;
  onCancel?: () => void;
  onSubmit: (data: { currentPassword: string; newPassword: string; minLength: number }) => void;
  clearCurrentKey?: number;
}

export function PasswordChangeForm(p: FormProps) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [localError, setLocalError] = useState<PasswordErrorView | null>(null);
  useEffect(() => {
    if ((p.clearCurrentKey ?? 0) > 0) setCurrent('');
  }, [p.clearCurrentKey]);

  const effectiveCurrent = p.mode === 'forced' ? p.fixedCurrent : current || undefined;
  const opts = useMemo(
    () => ({ identity: p.identity, current: effectiveCurrent }),
    [p.identity, effectiveCurrent],
  );
  const { policy, length, result } = usePasswordGuidance(next, opts);
  const reasons = new Set<PasswordRejectReason>(result.reasons);
  const st = (r: PasswordRejectReason): RuleState =>
    length === 0 ? 'idle' : reasons.has(r) ? 'fail' : 'ok';
  const rules: [string, string, RuleState][] = [
    ['too_short', `Minimal ${String(policy.minLength)} karakter`, st('too_short')],
  ];
  if (reasons.has('too_long'))
    rules.push(['too_long', `Maksimal ${String(policy.maxLength)} karakter`, 'fail']);
  rules.push(
    ['common', 'Bukan kata sandi umum atau pola berulang', st('common')],
    ['contains_identity', 'Bukan nama email, brand, atau "seduhin"', st('contains_identity')],
  );
  if (effectiveCurrent !== undefined)
    rules.push(['same_as_current', 'Berbeda dari kata sandi saat ini', st('same_as_current')]);
  rules.push([
    'confirm',
    'Konfirmasi kata sandi cocok',
    confirm.length === 0 ? 'idle' : confirm === next ? 'ok' : 'fail',
  ]);

  const bind = (setter: (v: string) => void) => (v: string) => {
    setter(v);
    setLocalError(null);
  };
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const cur = p.mode === 'forced' ? (p.fixedCurrent ?? '') : current;
    const msg =
      p.mode === 'voluntary' && cur.length === 0
        ? 'Isi kata sandi saat ini.'
        : next.length === 0
          ? 'Isi kata sandi baru.'
          : !result.ok
            ? result.reasons.map((r) => passwordReasonText(r, policy.minLength)).join(' ')
            : confirm !== next
              ? 'Konfirmasi kata sandi baru tidak cocok.'
              : null;
    if (msg !== null) {
      setLocalError({ message: msg, reasons: !result.ok && next.length > 0 ? result.reasons : [] });
      return;
    }
    setLocalError(null);
    p.onSubmit({ currentPassword: cur, newPassword: next, minLength: policy.minLength });
  };

  const err = localError ?? p.serverError;
  const lenTone =
    length > policy.maxLength
      ? 'text-danger'
      : length >= policy.minLength
        ? 'text-accent'
        : 'text-ink-dim';

  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={p.busy} className="flex flex-col gap-3">
        {p.intro && <p className="text-sm font-semibold text-ink-dim">{p.intro}</p>}
        {p.mode === 'voluntary' && (
          <PasswordField
            label="Kata sandi saat ini"
            value={current}
            onChange={bind(setCurrent)}
            autoComplete="current-password"
          />
        )}
        <PasswordField
          label="Kata sandi baru"
          value={next}
          onChange={bind(setNext)}
          autoComplete="new-password"
        />
        <div className="rounded-2xl border border-field-line bg-card p-3 text-xs">
          <div className="flex items-center justify-between gap-2 font-bold">
            <span className="text-ink-dim">Panjang kata sandi</span>
            <span data-testid="password-length" className={lenTone}>
              {length} / minimal {policy.minLength} karakter
            </span>
          </div>
          <ul aria-label="Syarat kata sandi" className="mt-2 flex flex-col gap-1">
            {rules.map(([id, text, state]) => (
              <li
                key={id}
                data-rule={id}
                data-state={state}
                className={cn('flex items-center gap-1.5 font-semibold', TONE[state])}
              >
                <span aria-hidden="true">{MARK[state]}</span>
                <span>{text}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-ink-muted">
            Boleh memakai spasi atau menempel (paste) dari pengelola sandi.
          </p>
        </div>
        <PasswordField
          label="Konfirmasi kata sandi baru"
          value={confirm}
          onChange={bind(setConfirm)}
          autoComplete="new-password"
        />
        <Button type="submit" variant="primary" size="lg" disabled={p.busy}>
          {p.busy ? 'Menyimpan…' : p.submitLabel}
        </Button>
        {p.onCancel && p.cancelLabel && (
          <Button variant="ghost" disabled={p.busy} onClick={p.onCancel}>
            {p.cancelLabel}
          </Button>
        )}
        <div role="alert" className="min-h-5 text-sm font-semibold text-danger">
          {err && err.reasons.length > 1 ? (
            <ul className="list-disc pl-5">
              {err.reasons.map((r) => (
                <li key={r}>{passwordReasonText(r, policy.minLength)}</li>
              ))}
            </ul>
          ) : (
            err?.message
          )}
        </div>
      </fieldset>
    </form>
  );
}
