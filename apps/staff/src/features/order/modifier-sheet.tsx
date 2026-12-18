import {
  initialModifierSelection,
  validateModifierSelection,
  type ModifierIssue,
  type ModifierSelection,
  type PosModifierGroup,
  type PosProduct,
  type PosVariant,
} from '@seduhin/contracts';
import { formatRupiah } from '@seduhin/ui';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '../../components/button';
import { cn } from '../../lib/cn';
import { modifiersTotal, resolveCartModifiers } from './cart';

// CORE_POS-007 · sheet varian & modifier (BR-02-3): aturan pilihan & default dari kontrak, sama dengan server.

const hintOf = (g: PosModifierGroup) => {
  const req =
    g.minSelect === 0
      ? `Opsional · maks ${String(g.maxSelect)}`
      : g.minSelect === g.maxSelect
        ? `Wajib · pilih ${String(g.minSelect)}`
        : `Wajib · pilih ${String(g.minSelect)}–${String(g.maxSelect)}`;
  return g.maxQtyPerOption > 1 ? `${req} · maks ${String(g.maxQtyPerOption)}/opsi` : req;
};

const issueText = (i: ModifierIssue) => {
  if (i.reason === 'BELOW_MIN') return `Pilih minimal ${String(i.min ?? 1)} opsi.`;
  if (i.reason === 'ABOVE_MAX') return `Maksimal ${String(i.max ?? 1)} pilihan di grup ini.`;
  if (i.reason === 'OPTION_QTY_ABOVE_MAX') return `Maksimal ${String(i.max ?? 1)}× per opsi.`;
  return i.reason === 'OPTION_UNAVAILABLE'
    ? 'Ada opsi tersimpan yang sudah tidak tersedia.'
    : 'Pilihan opsi tidak valid.';
};

const setOpt = (
  sel: ModifierSelection,
  g: PosModifierGroup,
  id: string,
  qty: number,
  exclusive: boolean,
): ModifierSelection => {
  const drop = exclusive ? new Set(g.options.map((o) => o.id)) : null;
  const rest = sel.filter((s) => s.optionId !== id && !drop?.has(s.optionId));
  return qty > 0 ? [...rest, { optionId: id, qty }] : rest;
};

const chipCls = (on: boolean) =>
  cn(
    'inline-flex min-h-11 items-center gap-2 rounded-2xl border px-3.5 py-2 text-left text-sm font-semibold wrap-break-word',
    on
      ? 'bg-primary border-transparent font-bold text-on-primary'
      : 'border-field-line bg-chip text-ink',
  );

export function ModifierSheet(props: {
  product: PosProduct;
  initialVariantId: string;
  savedSelection?: ModifierSelection;
  mode: 'add' | 'edit';
  onConfirm: (variant: PosVariant, selection: ModifierSelection) => void;
  onClose: () => void;
}) {
  const { product, mode, onClose, onConfirm } = props;
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [variantId, setVariantId] = useState(
    () =>
      product.variants.find((v) => v.id === props.initialVariantId)?.id ??
      product.variants[0]?.id ??
      '',
  );
  const [selection, setSelection] = useState<ModifierSelection>(() =>
    initialModifierSelection(product.modifierGroups, props.savedSelection),
  );

  // `onClose` dari induk berubah tiap render (mis. saat katalog di-refetch); lewat Effect Event agar fokus,
  // `inert`, dan listener Escape dipasang sekali selama sheet terbuka, bukan dilepas-pasang tiap render.
  const close = useEffectEvent(() => {
    onClose();
  });
  useEffect(() => {
    const opener = document.activeElement;
    const app = document.getElementById('app');
    app?.setAttribute('inert', '');
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      app?.removeAttribute('inert');
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  const variant = product.variants.find((v) => v.id === variantId) ?? product.variants[0];
  if (!variant) return null;
  const issues = validateModifierSelection(product.modifierGroups, selection);
  const qtyById = new Map(selection.map((s) => [s.optionId, s.qty]));
  const unavailable = issues.filter((i) => i.reason === 'OPTION_UNAVAILABLE');
  const unitTotal = variant.price + modifiersTotal(resolveCartModifiers(product, selection));
  const pick = (g: PosModifierGroup, id: string, qty: number, excl: boolean) => {
    setSelection((s) => setOpt(s, g, id, qty, excl));
  };

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-20 flex items-end justify-center bg-black/35 outline-none backdrop-blur-sm min-[681px]:items-center min-[681px]:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="glass-panel flex max-h-[90dvh] w-full max-w-lg flex-col rounded-t-[32px] min-[681px]:rounded-[28px]"
        style={{ background: 'var(--sd-body)' }}
      >
        <div className="flex justify-center pt-2.5 pb-1" aria-hidden="true">
          <span className="h-1.5 w-14 rounded-full bg-field-line" />
        </div>
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-panel-line px-5 pb-3">
          <div className="min-w-0">
            <p className="font-display text-[10px] font-bold tracking-[0.11em] text-accent">
              {mode === 'edit' ? 'UBAH ITEM' : 'PILIH MODIFIER'}
            </p>
            <h2 id={titleId} className="text-lg font-bold leading-tight wrap-break-word">
              {product.name}
            </h2>
          </div>
          <Button size="icon" variant="ghost" aria-label="Tutup" onClick={onClose}>
            ✕
          </Button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4">
          {product.variants.length > 1 && (
            <section aria-label="Varian" className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-bold">Varian</h3>
                <span className="text-xs text-ink-dim">Wajib · pilih 1</span>
              </div>
              <div role="radiogroup" aria-label="Varian" className="grid grid-cols-2 gap-2">
                {product.variants.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    role="radio"
                    aria-checked={v.id === variant.id}
                    onClick={() => {
                      setVariantId(v.id);
                    }}
                    className={cn(chipCls(v.id === variant.id), 'justify-between px-3')}
                  >
                    <span>{v.name}</span>
                    <span className="font-display tabular-nums">{formatRupiah(v.price)}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {unavailable.length > 0 && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-danger/30 bg-field p-3 text-sm text-danger"
            >
              <span className="font-semibold">Ada opsi tersimpan yang sudah tidak tersedia.</span>
              <Button
                variant="glass"
                onClick={() => {
                  const drop = new Set(unavailable.map((i) => i.optionId));
                  setSelection((s) => s.filter((x) => !drop.has(x.optionId)));
                }}
              >
                Hapus opsi tidak tersedia
              </Button>
            </div>
          )}

          {product.modifierGroups.map((g) => {
            const gIssues = issues.filter((i) => i.groupId === g.id);
            const gSum = g.options.reduce((s, o) => s + (qtyById.get(o.id) ?? 0), 0);
            const isRadio = g.maxSelect === 1 && g.maxQtyPerOption === 1;
            return (
              <section key={g.id} aria-label={g.name} className="flex flex-col gap-2">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-sm font-bold">{g.name}</h3>
                  <span className="text-xs text-ink-dim">{hintOf(g)}</span>
                </div>
                {gIssues.length > 0 && (
                  <p role="alert" className="text-xs font-semibold text-danger">
                    {gIssues.map(issueText).join(' ')}
                  </p>
                )}
                {g.maxQtyPerOption > 1 ? (
                  <div className="flex flex-col gap-2">
                    {g.options.map((o) => {
                      const qty = qtyById.get(o.id) ?? 0;
                      return (
                        <div
                          key={o.id}
                          className="flex items-center justify-between gap-2 rounded-2xl border border-field-line bg-field px-3 py-1.5"
                        >
                          <div className="min-w-0 flex-1 wrap-break-word">
                            <span className="block text-sm font-semibold">{o.name}</span>
                            {o.priceDelta > 0n && (
                              <span className="block font-display text-xs text-accent">
                                +{formatRupiah(o.priceDelta)}
                              </span>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              size="icon"
                              variant="ghost"
                              disabled={qty <= 0}
                              aria-label={`Kurangi ${o.name}`}
                              onClick={() => {
                                pick(g, o.id, qty - 1, false);
                              }}
                            >
                              −
                            </Button>
                            <span
                              className="w-6 text-center font-display text-sm font-bold tabular-nums"
                              aria-label={`Jumlah ${o.name}`}
                            >
                              {qty}
                            </span>
                            <Button
                              size="icon"
                              variant="ghost"
                              disabled={qty >= g.maxQtyPerOption || gSum >= g.maxSelect}
                              aria-label={`Tambah ${o.name}`}
                              onClick={() => {
                                pick(g, o.id, qty + 1, false);
                              }}
                            >
                              +
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div
                    role={isRadio ? 'radiogroup' : 'group'}
                    aria-label={g.name}
                    className="flex flex-wrap gap-2"
                  >
                    {g.options.map((o) => {
                      const on = (qtyById.get(o.id) ?? 0) > 0;
                      return (
                        <button
                          key={o.id}
                          type="button"
                          role={isRadio ? 'radio' : 'checkbox'}
                          aria-checked={on}
                          onClick={() => {
                            pick(g, o.id, on ? (isRadio && g.minSelect > 0 ? 1 : 0) : 1, isRadio);
                          }}
                          className={chipCls(on)}
                        >
                          <span>{o.name}</span>
                          {o.priceDelta > 0n && (
                            <span
                              className={cn(
                                'font-display text-xs tabular-nums',
                                on ? 'text-on-primary' : 'text-accent',
                              )}
                            >
                              +{formatRupiah(o.priceDelta)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>

        <footer className="flex shrink-0 items-center gap-2 border-t border-panel-line px-5 py-3">
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button
            variant="primary"
            size="lg"
            className="flex-1"
            disabled={issues.length > 0}
            onClick={() => {
              onConfirm(variant, selection);
            }}
          >
            {mode === 'edit' ? 'Simpan' : 'Tambah'} · {formatRupiah(unitTotal)}
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
