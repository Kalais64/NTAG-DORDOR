import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { Button } from './button';

/**
 * Dialog modal berisi form: judul, isi, galat, Batal + kirim (nonaktif selama `pending`). Portal ke body (panel kaca =
 * containing block `fixed`). Selama terbuka aplikasi di belakangnya `inert` (tak bisa difokus/diketuk); fokus pindah ke
 * dialog lalu kembali ke pemicu. Esc = Batal.
 */
export function FormDialog(props: {
  title: string;
  submitLabel: string;
  pending: boolean;
  error: string | null;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const { pending, onClose } = props;
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    const app = document.getElementById('app');
    app?.setAttribute('inert', '');
    panel.current?.focus();
    return () => {
      app?.removeAttribute('inert');
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [pending, onClose]);
  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-modal="true"
      aria-labelledby={id}
      tabIndex={-1}
      className="fixed inset-0 z-10 flex items-center justify-center bg-black/35 p-4 outline-none backdrop-blur-sm"
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          props.onSubmit();
        }}
        className="glass-panel flex max-h-full w-full max-w-md flex-col gap-3 overflow-y-auto rounded-[28px] p-5"
        style={{ background: 'var(--sd-body)' }}
      >
        <h2 id={id} className="text-lg font-bold">
          {props.title}
        </h2>
        {props.children}
        {props.error && (
          <p role="alert" className="text-sm font-semibold text-danger">
            {props.error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            Batal
          </Button>
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? 'Memproses…' : props.submitLabel}
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
