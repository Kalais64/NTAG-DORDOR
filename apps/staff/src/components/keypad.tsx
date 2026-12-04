import { cn } from '../lib/cn';

export type KeypadKey =
  '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '000' | 'C' | '⌫';

interface Props {
  /** Tombol kiri bawah: `C` (hapus semua, PIN) atau `000` (nominal). */
  extraKey: 'C' | '000';
  onKey: (key: KeypadKey) => void;
  disabled?: boolean;
  label: string;
}

const LABEL: Partial<Record<KeypadKey, string>> = { '⌫': 'Hapus satu digit', C: 'Hapus semua' };

/** Keypad angka layar sentuh, tombol 64px (di atas target 44px), bisa dipakai satu jempol. */
export function Keypad({ extraKey, onKey, disabled, label }: Props) {
  const keys: KeypadKey[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', extraKey, '0', '⌫'];
  return (
    <div role="group" aria-label={label} className="grid grid-cols-3 gap-2.5">
      {keys.map((k) => (
        <button
          key={k}
          type="button"
          disabled={disabled}
          aria-label={LABEL[k] ?? k}
          onClick={() => {
            onKey(k);
          }}
          className={cn(
            'h-16 rounded-2xl border border-field-line bg-card font-display text-2xl font-bold text-ink transition-transform active:scale-95 disabled:opacity-40',
            (k === 'C' || k === '⌫') && 'text-base text-ink-dim',
          )}
        >
          {k}
        </button>
      ))}
    </div>
  );
}
