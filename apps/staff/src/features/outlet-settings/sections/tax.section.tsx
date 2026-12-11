import {
  TaxSettingsResponseSchema,
  UpdateTaxSettingsRequestSchema,
  UpdateTaxSettingsResponseSchema,
  type OutletTaxSettings,
  type Rupiah,
} from '@seduhin/contracts';
import { formatRupiah } from '@seduhin/ui';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';

import { Button } from '../../../components/button';
import { cn } from '../../../lib/cn';
import { commonErrorText } from '../../../lib/error-text';
import { boApi, boGet } from '../../backoffice-auth/bo-session';
import { Choice, NumberField, SaveBar } from '../fields';
import { bpToPercent, percentToBp } from '../percent';
import type { SettingsSection } from './registry';
import { previewReceipt } from './tax-preview';

/** `GET /outlets/{outletId}/tax-settings` (CORE_POS-005); di bawah `['bo']` agar ikut dibuang saat Keluar. */
export const taxSettingsQuery = (outletId: string) =>
  queryOptions({
    queryKey: ['bo', 'outlet', outletId, 'tax-settings'] as const,
    queryFn: () => boGet(`/outlets/${outletId}/tax-settings`, TaxSettingsResponseSchema),
  });

/** Isian form: teks persen disimpan apa adanya; bp di `settings` hanya dipakai bila teksnya valid. */
interface Draft {
  settings: OutletTaxSettings;
  tax: string;
  sc: string;
}
const draftOf = (settings: OutletTaxSettings): Draft => ({
  settings,
  tax: bpToPercent(settings.taxBp),
  sc: bpToPercent(settings.scBp),
});
const bpIn = (text: string, max: number) => {
  const bp = percentToBp(text);
  return bp !== null && bp <= max ? bp : null;
};

const Line = ({ label, value, strong }: { label: ReactNode; value: Rupiah; strong?: boolean }) => (
  <div className={cn('flex justify-between gap-2.5', strong && 'text-base font-bold')}>
    <dt>{label}</dt>
    <dd className="tabular-nums">{formatRupiah(value)}</dd>
  </div>
);

/** Bagian "Pajak & service charge" (CORE_POS-005): satu form, contoh nota lokal, kunci optimistik `version`. */
function TaxSettingsForm({ outletId }: { outletId: string }) {
  const queryClient = useQueryClient();
  const query = useQuery(taxSettingsQuery(outletId));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const save = useMutation({
    mutationFn: (body: { settings: OutletTaxSettings; version: number }) =>
      boApi(`/outlets/${outletId}/tax-settings`, UpdateTaxSettingsResponseSchema, {
        method: 'PUT',
        body: UpdateTaxSettingsRequestSchema.encode(body),
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(taxSettingsQuery(outletId).queryKey, (old) =>
        old ? { ...old, ...res } : old,
      );
      setDraft(null);
      setSaved(res.version);
    },
  });

  if (query.isPending) return <p role="status">Memuat setelan pajak…</p>;
  if (query.isError)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="text-sm font-semibold text-danger">
          {commonErrorText(query.error)}
        </p>
        <Button onClick={() => void query.refetch()}>Coba lagi</Button>
      </div>
    );

  const { canEdit, version } = query.data;
  const form = draft ?? draftOf(query.data.settings);
  const taxBad = bpIn(form.tax, 1000) === null;
  const scBad = bpIn(form.sc, 10_000) === null;
  const valid = !taxBad && !scBad;
  const { settings } = form;
  const preview = previewReceipt(settings);

  const edit = (patch: Partial<Draft>) => {
    setDraft({ ...form, ...patch });
    setSaved(null);
    save.reset();
  };
  const set = <K extends keyof OutletTaxSettings>(key: K) => ({
    value: form.settings[key],
    onChange: (v: OutletTaxSettings[K]) => {
      edit({ settings: { ...form.settings, [key]: v } });
    },
  });
  /** Teks persen disimpan apa adanya; bp di `settings` ikut berubah hanya bila teksnya valid. */
  const percent = (text: 'tax' | 'sc', key: 'taxBp' | 'scBp', max: number) => (v: string) => {
    const bp = bpIn(v, max);
    edit({ [text]: v, settings: bp === null ? form.settings : { ...form.settings, [key]: bp } });
  };
  const reload = () => {
    setDraft(null);
    save.reset();
    void query.refetch();
  };

  return (
    <div className="grid gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_320px]">
      <fieldset disabled={!canEdit} className="flex min-w-0 flex-col gap-4 border-0 p-0">
        <legend className="sr-only">Setelan pajak & service charge</legend>
        {!canEdit && (
          <p role="note" className="rounded-2xl bg-field px-3 py-2 text-sm font-semibold">
            Hanya-baca: setelan pajak hanya bisa diubah Owner.
          </p>
        )}
        <Choice
          label="Harga menu"
          options={[
            [false, 'Belum termasuk PB1'],
            [true, 'Sudah termasuk PB1'],
          ]}
          {...set('priceIncludesTax')}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberField
            suffix="%"
            label="Tarif PB1"
            value={form.tax}
            error={taxBad ? 'Isi 0–10, maksimal 2 desimal (mis. 10 atau 5,5).' : null}
            help="Outlet dengan omzet di bawah ambang PBJT daerah memakai PB1 0%."
            onChange={percent('tax', 'taxBp', 1000)}
          />
          <NumberField
            suffix="%"
            label="Service charge"
            value={form.sc}
            error={scBad ? 'Isi 0–100, maksimal 2 desimal.' : null}
            onChange={percent('sc', 'scBp', 10_000)}
          />
        </div>
        <Choice
          label="Dasar service charge"
          options={[
            ['after_discount', 'Setelah diskon'],
            ['before_discount', 'Sebelum diskon'],
          ]}
          {...set('scBase')}
        />
        <Choice
          label="Service charge kena PB1"
          options={[
            [true, 'Ya'],
            [false, 'Tidak'],
          ]}
          {...set('taxOnServiceCharge')}
        />
        <Choice
          label="Pembulatan tunai"
          options={[
            ['none', 'Tanpa pembulatan'],
            ['down', 'Ke bawah'],
          ]}
          {...set('cashRoundingMode')}
        />
        {form.settings.cashRoundingMode === 'down' && (
          <Choice
            label="Kelipatan pembulatan"
            options={([100, 500, 1000] as const).map((u) => [u, formatRupiah(BigInt(u))] as const)}
            {...set('cashRoundingUnit')}
          />
        )}
      </fieldset>

      <aside
        aria-label="Contoh nota"
        className="flex flex-col gap-2.5 self-start rounded-[26px] border border-dashed border-field-line bg-field p-4 text-sm"
      >
        <h3 className="font-display text-[10px] font-bold tracking-[0.11em] text-accent">
          CONTOH NOTA · MENU {formatRupiah(preview.menu)}
        </h3>
        <dl className="flex flex-col gap-1.5">
          <Line label="DPP PB1" value={preview.dpp} />
          <Line
            label={`Service charge ${bpToPercent(settings.scBp)}%`}
            value={preview.serviceCharge}
          />
          <Line
            label={`PB1 ${bpToPercent(settings.taxBp)}%${settings.priceIncludesTax ? ' (termasuk harga)' : ''}`}
            value={preview.tax}
          />
          <Line label="Total" value={preview.total} strong />
          <Line label="Pembulatan tunai" value={preview.rounding} />
          <Line label="Dibayar tunai" value={preview.payable} strong />
        </dl>
        {!valid && <p className="text-xs text-ink-dim">Memakai tarif valid terakhir.</p>}
      </aside>

      {canEdit && (
        <div className="min-[900px]:col-span-2">
          <SaveBar
            disabled={!draft || !valid}
            pending={save.isPending}
            saved={
              saved === null
                ? null
                : `Tersimpan (versi ${String(saved)}). Berlaku untuk order baru mulai sekarang.`
            }
            error={save.error}
            onSave={() => {
              save.mutate({ settings, version });
            }}
            onReload={reload}
          />
        </div>
      )}
    </div>
  );
}

export const section: SettingsSection = {
  id: 'pajak',
  order: 10,
  title: 'Pajak & service charge',
  Component: TaxSettingsForm,
};
