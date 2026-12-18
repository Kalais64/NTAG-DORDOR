import type { PosCatalogResponse, PosProduct, PosVariant } from '@seduhin/contracts';
import { formatRupiah, parseRupiahDigits } from '@seduhin/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '../../components/button';
import { Shell } from '../../components/shell';
import { cn } from '../../lib/cn';
import { commonErrorText, isOutletNotReady } from '../../lib/error-text';
import { useMediaQuery } from '../../lib/media';
import { useOnline } from '../../lib/online';
import { ApiFailure } from '../../lib/api';
import { SHIFT_KEY, useCurrentShift } from '../shift/use-current-shift';
import {
  addVariant,
  changedLine,
  changeQty,
  formatModifierLabel,
  isLocked,
  modifiersTotal,
  previewTotals,
  replaceLine,
  syncCartLines,
  type Cart,
  type CartLine,
} from './cart';
import { cartStore, useCart } from './cart-store';
import { ModifierSheet } from './modifier-sheet';
import { payCash, payErrorText, type PaidOrder } from './pay';
import { CATALOG_KEY, useCartLoaded, useCatalog } from './use-catalog';

const pct = (bp: number) => `${new Intl.NumberFormat('id-ID').format(bp / 100)}%`;
const NOTES = [50_000n, 100_000n];
/** Layar pendek (mis. Galaxy Tab S4 landscape, 712px): rincian total diringkas agar daftar item kebagian tinggi. */
const SHORT_SCREEN = '(max-height: 760px)';
const FLASH = 'cart-line-flash';

/** Gulir ke baris (hanya sejauh perlu) lalu sorot singkat; animasi diulang bila baris yang sama diketuk lagi. */
function revealLine(el: HTMLElement) {
  // `container: 'nearest'` (Chrome 140+): hanya daftar item yang menggulir, bukan halaman. Peramban lain
  // mengabaikannya; di tablet halaman kasir tidak menggulir sehingga hasilnya sama.
  if (typeof el.scrollIntoView === 'function')
    el.scrollIntoView({ block: 'nearest', container: 'nearest' } as ScrollIntoViewOptions);
  el.classList.remove(FLASH);
  el.getBoundingClientRect(); // paksa reflow agar animasi mulai ulang
  el.classList.add(FLASH);
}

export function CashierPage() {
  const catalog = useCatalog();
  const loaded = useCartLoaded();
  const businessDate = useCurrentShift().data?.shift?.businessDate ?? '';
  const [sheet, setSheet] = useState<SheetState | null>(null);
  return (
    <Shell title="Kasir" fill>
      {catalog.isError && (
        <p role="alert" className="p-6 text-center font-semibold text-danger">
          {isOutletNotReady(catalog.error)
            ? commonErrorText(catalog.error)
            : 'Katalog gagal dimuat. Periksa koneksi lalu muat ulang.'}
        </p>
      )}
      {catalog.data && loaded.isSuccess && (
        // Tablet: dua kolom setinggi layar; katalog dan daftar item menggulir sendiri-sendiri (pola Moka/Majoo).
        <div className="grid items-start gap-4 min-[681px]:min-h-0 min-[681px]:flex-1 min-[681px]:grid-cols-[minmax(0,1fr)_300px] min-[681px]:grid-rows-[minmax(0,1fr)] min-[681px]:items-stretch min-[961px]:grid-cols-[minmax(0,1fr)_370px]">
          <CatalogPanel
            catalog={catalog.data}
            onPick={(product, variant) => {
              // Produk tanpa grup modifier langsung masuk keranjang (alur cepat tanpa sheet).
              if (product.modifierGroups.length > 0)
                setSheet({ product, variantId: variant.id, line: null });
              else cartStore.update((c) => addVariant(c, product, variant));
            }}
          />
          <Register
            catalog={catalog.data}
            businessDate={businessDate}
            onEditLine={(line, product) => {
              setSheet({ product, variantId: line.variantId, line });
            }}
          />
        </div>
      )}
      {sheet && (
        <ModifierSheet
          key={sheet.line?.key ?? `${sheet.product.id}:${sheet.variantId}`}
          product={sheet.product}
          initialVariantId={sheet.variantId}
          savedSelection={sheet.line?.modifiers.map(({ optionId, qty }) => ({ optionId, qty }))}
          mode={sheet.line ? 'edit' : 'add'}
          onClose={() => {
            setSheet(null);
          }}
          onConfirm={(variant, selection) => {
            const { product, line } = sheet;
            cartStore.update((c) =>
              line
                ? replaceLine(c, line.key, product, variant, selection)
                : addVariant(c, product, variant, selection),
            );
            setSheet(null);
          }}
        />
      )}
    </Shell>
  );
}

/** `line` terisi = ubah baris keranjang (pilihan tersimpan dipertahankan). */
interface SheetState {
  product: PosProduct;
  variantId: string;
  line: CartLine | null;
}

function CatalogPanel({
  catalog,
  onPick,
}: {
  catalog: PosCatalogResponse;
  onPick: (product: PosProduct, variant: PosVariant) => void;
}) {
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const locked = isLocked(useCart());
  const pill = (active: boolean) =>
    cn(
      'min-h-11 rounded-full border border-field-line bg-chip px-4 text-sm font-semibold text-ink-dim',
      active && 'bg-primary border-transparent font-bold text-on-primary',
    );
  return (
    <section aria-label="Katalog" className="min-[681px]:min-h-0 min-[681px]:overflow-y-auto">
      <div className="mb-3 flex flex-wrap gap-2" role="toolbar" aria-label="Kategori">
        <button
          type="button"
          className={pill(categoryId === null)}
          aria-pressed={categoryId === null}
          onClick={() => {
            setCategoryId(null);
          }}
        >
          Semua
        </button>
        {catalog.categories.map((c) => (
          <button
            key={c.id}
            type="button"
            className={pill(categoryId === c.id)}
            aria-pressed={categoryId === c.id}
            onClick={() => {
              setCategoryId(c.id);
            }}
          >
            {c.name}
          </button>
        ))}
      </div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-3">
        {catalog.products
          .filter((p) => categoryId === null || p.categoryId === categoryId)
          .map((p) => (
            <li
              key={p.id}
              className="flex flex-col items-center gap-2 rounded-3xl border border-panel-line bg-card p-3 text-center shadow-sm"
            >
              <span
                aria-hidden="true"
                className="bg-badge flex size-16 items-center justify-center rounded-2xl font-display text-2xl font-bold"
              >
                {p.name.charAt(0)}
              </span>
              <strong className="text-sm leading-tight">{p.name}</strong>
              {p.variants.map((v) => (
                <Button
                  key={v.id}
                  className="w-full justify-between rounded-2xl px-3"
                  disabled={locked}
                  aria-label={`Tambah ${p.name} ${v.name} ${formatRupiah(v.price)}`}
                  onClick={() => {
                    onPick(p, v);
                  }}
                >
                  <span>{v.name}</span>
                  <span className="font-display text-accent">{formatRupiah(v.price)}</span>
                </Button>
              ))}
            </li>
          ))}
      </ul>
    </section>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn('flex justify-between text-sm', strong && 'text-base font-bold')}>
      <span className={strong ? '' : 'text-ink-dim'}>{label}</span>
      <span className={cn('font-display tabular-nums', strong && 'text-xl text-accent')}>
        {value}
      </span>
    </div>
  );
}

const Chevron = ({ up }: { up: boolean }) => (
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    className={cn('size-4 text-ink-dim motion-safe:transition-transform', up && 'rotate-180')}
  >
    <path
      d="m6 9 6 6 6-6"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** Rincian Subtotal, SC, PB1 dan pembulatan (pratinjau; angka final dari server). */
function TaxRows({
  totals,
  tax,
}: {
  totals: NonNullable<ReturnType<typeof previewTotals>>;
  tax: PosCatalogResponse['taxSettings'];
}) {
  return (
    <>
      <Row label="Subtotal" value={formatRupiah(totals.netTotal)} />
      {totals.serviceCharge > 0n && (
        <Row label={`Service charge ${pct(tax.scBp)}`} value={formatRupiah(totals.serviceCharge)} />
      )}
      {tax.priceIncludesTax ? (
        <Row label={`PB1 ${pct(tax.taxBp)} termasuk`} value={formatRupiah(totals.taxTotal)} />
      ) : (
        <Row label={`PB1 ${pct(tax.taxBp)}`} value={formatRupiah(totals.taxTotal)} />
      )}
      {totals.rounding !== 0n && <Row label="Pembulatan" value={formatRupiah(totals.rounding)} />}
    </>
  );
}

function Register({
  catalog,
  businessDate,
  onEditLine,
}: {
  catalog: PosCatalogResponse;
  businessDate: string;
  onEditLine: (line: CartLine, product: PosProduct) => void;
}) {
  const productOf = new Map(catalog.products.flatMap((p) => p.variants.map((v) => [v.id, p])));
  const cart = useCart();
  const online = useOnline();
  const [paid, setPaid] = useState<PaidOrder | null>(null);
  const queryClient = useQueryClient();
  const tax = catalog.taxSettings;
  const locked = isLocked(cart);
  // Pratinjau selalu dari katalog + setelan terbaru (bukan campuran baris lama dan pajak baru). Body berisi
  // varian, qty, pilihan modifier, dan `expectedTotal` = total pratinjau ini (guard kesegaran CORE_POS-007);
  // selama hasil belum pasti, kiriman ulang memakai body + kunci tersimpan (lihat `resolveKey`).
  const lines = syncCartLines(cart.lines, catalog);
  const totals = previewTotals(lines, tax);
  const pay = useMutation({
    mutationFn: () => payCash(totals?.payable),
    onSuccess: setPaid,
    onError: async (e) => {
      const code = e instanceof ApiFailure ? e.code : undefined;
      // Server sumber kebenaran: muat ulang katalog/shift agar layar mengikuti keadaan terbaru.
      if (
        code === 'VARIANT_NOT_FOUND' ||
        code === 'PRICE_CHANGED' ||
        code === 'MODIFIER_SELECTION_INVALID'
      )
        await queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
      if (code === 'NO_OPEN_SHIFT') await queryClient.invalidateQueries({ queryKey: SHIFT_KEY });
    },
  });
  const short = useMediaQuery(SHORT_SCREEN);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const lineEls = useRef(new Map<string, HTMLLIElement>());
  const prevLines = useRef<readonly CartLine[]>(cart.lines);
  // Item baru/diubah (dari katalog atau +/−) selalu terlihat: daftar digulir ke barisnya dan barisnya disorot.
  useEffect(() => {
    const id = changedLine(prevLines.current, cart.lines);
    prevLines.current = cart.lines;
    const el = id === null ? undefined : lineEls.current.get(id);
    if (el) revealLine(el);
  }, [cart.lines]);
  const edit = (fn: (c: Cart) => Cart) => {
    cartStore.update(fn);
  };
  // Saat terkunci, kirim ulang dengan kunci yang sama selalu boleh: server yang memutuskan (replay bila order
  // sudah tercipta, atau 4xx → kunci dibuka). Kembalian & nominal Bayar disembunyikan karena angka final dari server.
  const change =
    !locked && totals && cart.tendered !== null ? cart.tendered - totals.payable : null;
  const canPay =
    online && !pay.isPending && (locked || (totals !== null && change !== null && change >= 0n));
  const message = !online
    ? 'Butuh koneksi untuk pembayaran.'
    : pay.isError
      ? payErrorText(pay.error)
      : locked && !pay.isPending
        ? 'Pembayaran belum selesai. Ketuk Bayar untuk melanjutkan.'
        : null;

  return (
    <aside
      className="glass-panel flex flex-col gap-2.5 rounded-[28px] p-4 min-[681px]:min-h-0 short:gap-2 short:p-3"
      aria-label="Keranjang"
    >
      <div className="flex shrink-0 flex-col gap-2.5 short:gap-2">
        {/* Ringkas (tanpa judul besar) agar daftar item kebagian tinggi di tablet landscape. */}
        <h2 className="font-display text-[10px] font-bold tracking-[0.11em] text-accent">
          <span className="sr-only">Keranjang · </span>ORDER BARU · {businessDate}
        </h2>
        <div
          className="grid grid-cols-2 gap-1 rounded-full bg-field p-1"
          role="radiogroup"
          aria-label="Jenis layanan"
        >
          {(['take_away', 'dine_in'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={cart.serviceType === t}
              disabled={locked}
              className={cn(
                'min-h-11 rounded-full text-sm font-bold text-ink-dim',
                cart.serviceType === t && 'bg-card text-ink shadow-sm',
              )}
              onClick={() => {
                edit((c) => ({ ...c, serviceType: t }));
              }}
            >
              {t === 'take_away' ? 'Bawa pulang' : 'Makan di sini'}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <input
            aria-label="Nama pelanggan atau meja"
            placeholder="Nama / meja"
            maxLength={40}
            disabled={locked}
            value={cart.label}
            onChange={(e) => {
              const label = e.target.value;
              edit((c) => ({ ...c, label }));
            }}
            className="min-h-11 min-w-0 flex-1 rounded-2xl border border-field-line bg-field px-3 text-sm"
          />
          <Button
            className="shrink-0"
            disabled={locked || cart.lines.length === 0}
            onClick={() => {
              edit((c) => ({ ...c, lines: [], tendered: null }));
            }}
          >
            Kosongkan
          </Button>
        </div>
      </div>
      <ul
        className="flex max-h-72 min-h-14 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain min-[681px]:max-h-none"
        aria-label="Item"
      >
        {cart.lines.length === 0 && (
          <li className="py-6 text-center text-sm text-ink-muted">
            Ketuk menu untuk menambah item.
          </li>
        )}
        {lines.map((l) => (
          <li
            key={l.key}
            ref={(el) => {
              if (el) lineEls.current.set(l.key, el);
              else lineEls.current.delete(l.key);
            }}
            onAnimationEnd={(e) => {
              e.currentTarget.classList.remove(FLASH);
            }}
            className="flex items-center gap-2 rounded-2xl border border-field-line bg-field px-3 py-1.5 text-sm short:py-1"
          >
            {/* Nama panjang dibungkus ke baris berikutnya (tanpa elipsis); kontrol qty tidak menyusut. */}
            <CartLineInfo
              line={l}
              product={productOf.get(l.variantId)}
              locked={locked}
              onEdit={onEditLine}
            />
            <Button
              size="icon"
              variant="ghost"
              disabled={locked}
              aria-label={`Kurangi ${l.variantName}`}
              onClick={() => {
                edit((c) => changeQty(c, l.key, -1));
              }}
            >
              −
            </Button>
            <span
              className="w-6 shrink-0 text-center font-display font-bold"
              aria-label={`Jumlah ${l.variantName}`}
            >
              {l.qty}
            </span>
            <Button
              size="icon"
              variant="ghost"
              disabled={locked}
              aria-label={`Tambah ${l.variantName}`}
              onClick={() => {
                edit((c) => changeQty(c, l.key, 1));
              }}
            >
              +
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex shrink-0 flex-col gap-2.5 short:gap-2">
        {totals && (
          <div
            role="group"
            className="flex flex-col gap-0.5 border-t border-panel-line pt-2.5 short:pt-1.5"
            aria-label="Total"
          >
            {short ? (
              // Layar pendek: satu baris Total yang membuka rincian (pola disclosure WAI-ARIA).
              <>
                <button
                  type="button"
                  aria-expanded={detailsOpen}
                  aria-controls={detailsId}
                  onClick={() => {
                    setDetailsOpen((o) => !o);
                  }}
                  className="-mx-2 flex min-h-11 items-center justify-between gap-2 rounded-2xl px-2 text-base font-bold hover:bg-field"
                >
                  <span className="flex items-center gap-1.5">
                    Total
                    <Chevron up={detailsOpen} />
                  </span>
                  <span className="font-display text-xl text-accent tabular-nums">
                    {formatRupiah(totals.payable)}
                  </span>
                </button>
                {detailsOpen && (
                  <div id={detailsId} className="flex flex-col gap-0.5">
                    <TaxRows totals={totals} tax={tax} />
                  </div>
                )}
              </>
            ) : (
              <>
                <TaxRows totals={totals} tax={tax} />
                <Row label="Total" value={formatRupiah(totals.payable)} strong />
              </>
            )}
          </div>
        )}
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Uang tunai cepat">
          <Button
            className="px-2"
            disabled={!totals || locked}
            onClick={() => {
              if (totals) edit((c) => ({ ...c, tendered: totals.payable }));
            }}
          >
            Uang pas
          </Button>
          {NOTES.map((n) => (
            <Button
              key={String(n)}
              className="px-2"
              disabled={!totals || locked}
              onClick={() => {
                edit((c) => ({ ...c, tendered: n }));
              }}
            >
              {formatRupiah(n).slice(2)}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <input
            aria-label="Uang tunai"
            inputMode="numeric"
            placeholder="Nominal lain"
            disabled={!totals || locked}
            value={cart.tendered === null ? '' : formatRupiah(cart.tendered)}
            onChange={(e) => {
              const tendered = parseRupiahDigits(e.target.value);
              edit((c) => ({ ...c, tendered }));
            }}
            className="min-h-11 min-w-0 flex-1 rounded-2xl border border-field-line bg-field px-3 font-display text-lg"
          />
          {change !== null && (
            <div className="shrink-0 text-right">
              <span className="block text-xs text-ink-dim">Kembalian</span>
              <span className="block font-display font-bold text-accent tabular-nums">
                {change >= 0n ? formatRupiah(change) : 'Uang kurang'}
              </span>
            </div>
          )}
        </div>
        {/* Hanya dirender bila ada pesan, agar tidak memakan tinggi panel. */}
        {message && (
          <p role="alert" className="text-sm font-semibold text-danger">
            {message}
          </p>
        )}
        <Button
          variant="primary"
          size="lg"
          disabled={!canPay}
          onClick={() => {
            pay.mutate();
          }}
        >
          {pay.isPending
            ? 'Memproses…'
            : locked
              ? 'Bayar'
              : `Bayar ${totals ? formatRupiah(totals.payable) : ''}`}
        </Button>
      </div>
      {paid && (
        <ReceiptDialog
          order={paid}
          onClose={() => {
            setPaid(null);
            pay.reset();
          }}
        />
      )}
    </aside>
  );
}

/** Nama + harga satuan (varian + modifier) + ringkasan modifier; produk bermodifier: ketuk untuk ubah (≥44px). */
function CartLineInfo(props: {
  line: CartLine;
  product: PosProduct | undefined;
  locked: boolean;
  onEdit: (line: CartLine, product: PosProduct) => void;
}) {
  const { line: l, product, locked, onEdit } = props;
  const content = (
    <>
      <strong className="block leading-snug">{l.productName}</strong>
      <span className="block text-xs leading-snug text-ink-dim">
        {l.variantName} ·{' '}
        <span className="whitespace-nowrap">
          {formatRupiah(l.unitPrice + modifiersTotal(l.modifiers))}
        </span>
      </span>
      {l.modifiers.length > 0 && (
        <span className="mt-0.5 block text-xs leading-snug text-ink-muted">
          {l.modifiers.map(formatModifierLabel).join(', ')}
        </span>
      )}
    </>
  );
  if (!product || product.modifierGroups.length === 0)
    return <span className="min-w-0 flex-1 wrap-break-word">{content}</span>;
  return (
    <button
      type="button"
      disabled={locked}
      aria-label={`Ubah ${l.productName} ${l.variantName}`}
      onClick={() => {
        onEdit(l, product);
      }}
      className="min-h-11 min-w-0 flex-1 rounded-xl text-left wrap-break-word disabled:pointer-events-none"
    >
      {content}
    </button>
  );
}

function ReceiptDialog({ order, onClose }: { order: PaidOrder; onClose: () => void }) {
  // Portal ke body: panel kaca (backdrop-filter) menjadi containing block untuk `fixed`.
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-title"
      className="fixed inset-0 z-10 flex items-center justify-center bg-black/35 p-4 backdrop-blur-sm"
    >
      <div
        className="glass-panel flex w-full max-w-sm flex-col items-center gap-3 rounded-[28px] p-6 text-center"
        style={{ background: 'var(--sd-body)' }}
      >
        <p
          id="receipt-title"
          className="font-display text-xs font-bold tracking-[0.11em] text-accent"
        >
          LUNAS · NOTA
        </p>
        <p className="font-display text-3xl font-bold">{order.receiptNo}</p>
        <ul className="max-h-40 w-full space-y-1.5 overflow-y-auto border-y border-panel-line py-2 text-left text-xs">
          {order.lines.map((l) => (
            <li key={l.lineNo}>
              <div className="flex justify-between gap-2 font-semibold">
                <span className="min-w-0 wrap-break-word">
                  {l.qty}× {l.productName} ({l.variantName})
                </span>
                <span className="shrink-0 font-display tabular-nums">{formatRupiah(l.gross)}</span>
              </div>
              {l.modifiers && l.modifiers.length > 0 && (
                <p className="text-ink-dim">{l.modifiers.map(formatModifierLabel).join(', ')}</p>
              )}
            </li>
          ))}
        </ul>
        <div className="w-full">
          <Row label="Total" value={formatRupiah(order.payment.amount)} />
          <Row label="Tunai" value={formatRupiah(order.payment.tendered)} />
        </div>
        <div className="w-full rounded-2xl bg-field p-3">
          <p className="text-sm text-ink-dim">Kembalian</p>
          <p className="font-display text-4xl font-bold text-accent">
            {formatRupiah(order.payment.change)}
          </p>
        </div>
        <Button variant="primary" size="lg" className="w-full" autoFocus onClick={onClose}>
          Order baru
        </Button>
      </div>
    </div>,
    document.body,
  );
}
