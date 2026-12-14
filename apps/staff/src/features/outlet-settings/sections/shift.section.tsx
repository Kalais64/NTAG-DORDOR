import {
  DAY_AUTO_CLOSE_DELAY_MAX_MINUTES,
  SHIFT_SETTING_RUPIAH_MAX,
  ShiftSettingsResponseSchema,
  UpdateShiftSettingsRequestSchema,
  UpdateShiftSettingsResponseSchema,
  type OutletShiftSettings,
  type Rupiah,
} from '@seduhin/contracts';
import { formatRupiah } from '@seduhin/ui';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';

import { Button } from '../../../components/button';
import { cn } from '../../../lib/cn';
import { commonErrorText } from '../../../lib/error-text';
import { boApi, boGet } from '../../backoffice-auth/bo-session';
import { NumberField, SaveBar, Switch } from '../fields';
import type { SettingsSection } from './registry';

/** `GET /outlets/{outletId}/shift-settings` (CORE_SHIFT-002); di bawah `['bo']` agar ikut dibuang saat Keluar. */
export const shiftSettingsQuery = (outletId: string) =>
  queryOptions({
    queryKey: ['bo', 'outlet', outletId, 'shift-settings'] as const,
    queryFn: () => boGet(`/outlets/${outletId}/shift-settings`, ShiftSettingsResponseSchema),
  });

const MAX_RUPIAH_TEXT = formatRupiah(SHIFT_SETTING_RUPIAH_MAX);
const NON_NEGATIVE_INT = /^\d+$/;

/**
 * Mengurai teks nominal Rupiah (`"Rp200.000"`, `"200000"`, `"0"`) menjadi `Rupiah` bigint sesuai batas kontrak
 * (`0`–`SHIFT_SETTING_RUPIAH_MAX`). Angka negatif atau non-integer ditolak eksplisit.
 */
export function parseShiftRupiah(raw: string): {
  value: Rupiah | null;
  error: string | null;
  formatted: string;
} {
  const trimmed = raw.trim();
  const body = trimmed.replace(/^Rp\s*/i, '');
  if (trimmed === '' || body === '') {
    return {
      value: null,
      error: `Nominal wajib diisi (Rp0–${MAX_RUPIAH_TEXT}).`,
      formatted: '',
    };
  }
  if (body.startsWith('-') || body.startsWith('−')) {
    return {
      value: null,
      error: `Nominal tidak boleh negatif (Rp0–${MAX_RUPIAH_TEXT}).`,
      formatted: raw,
    };
  }
  if (!/^[\d.]+$/.test(body)) {
    return {
      value: null,
      error: `Isi nominal bulat dalam Rupiah (Rp0–${MAX_RUPIAH_TEXT}).`,
      formatted: raw,
    };
  }
  const digits = body.replace(/\./g, '');
  if (digits === '') {
    return {
      value: null,
      error: `Nominal wajib diisi (Rp0–${MAX_RUPIAH_TEXT}).`,
      formatted: '',
    };
  }
  const amount = BigInt(digits);
  const formatted = formatRupiah(amount);
  if (amount > SHIFT_SETTING_RUPIAH_MAX) {
    return {
      value: null,
      error: `Maksimal ${MAX_RUPIAH_TEXT}.`,
      formatted,
    };
  }
  return { value: amount, error: null, formatted };
}

function parseDelayMinutes(raw: string): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!NON_NEGATIVE_INT.test(trimmed)) {
    return {
      value: null,
      error: `Isi bilangan bulat 0–${String(DAY_AUTO_CLOSE_DELAY_MAX_MINUTES)} menit.`,
    };
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n > DAY_AUTO_CLOSE_DELAY_MAX_MINUTES) {
    return {
      value: null,
      error: `Isi bilangan bulat 0–${String(DAY_AUTO_CLOSE_DELAY_MAX_MINUTES)} menit.`,
    };
  }
  return { value: n, error: null };
}

interface Draft {
  defaultOpeningFloat: string;
  cashVarianceTolerance: string;
  cashOutApprovalLimit: string;
  blindClose: boolean;
  dayAutoCloseDelayMinutes: string;
}

const draftOf = (s: OutletShiftSettings): Draft => ({
  defaultOpeningFloat: formatRupiah(s.defaultOpeningFloat),
  cashVarianceTolerance: formatRupiah(s.cashVarianceTolerance),
  cashOutApprovalLimit: formatRupiah(s.cashOutApprovalLimit),
  blindClose: s.blindClose,
  dayAutoCloseDelayMinutes: String(s.dayAutoCloseDelayMinutes),
});

const sameShiftSettings = (a: OutletShiftSettings, b: OutletShiftSettings) =>
  a.defaultOpeningFloat === b.defaultOpeningFloat &&
  a.cashVarianceTolerance === b.cashVarianceTolerance &&
  a.cashOutApprovalLimit === b.cashOutApprovalLimit &&
  a.blindClose === b.blindClose &&
  a.dayAutoCloseDelayMinutes === b.dayAutoCloseDelayMinutes;

function RupiahField(props: {
  label: string;
  value: string;
  error: string | null;
  help: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  const note = props.error ?? props.help;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-bold">
        {props.label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={props.value}
        aria-invalid={props.error !== null}
        aria-describedby={`${id}-note`}
        onChange={(e) => {
          const raw = e.target.value;
          const parsed = parseShiftRupiah(raw);
          props.onChange(parsed.formatted);
        }}
        className="min-h-12 w-full rounded-2xl border border-field-line bg-field px-3 text-base font-bold text-ink tabular-nums aria-invalid:border-danger disabled:opacity-60"
      />
      <p
        id={`${id}-note`}
        className={cn('text-xs', props.error ? 'font-semibold text-danger' : 'text-ink-dim')}
      >
        {note}
      </p>
    </div>
  );
}

/** Bagian "Shift & kas" (CORE_SHIFT-002): kas awal default, toleransi selisih, batas kas keluar, hitung buta, jeda tutup hari. */
function ShiftSettingsForm({ outletId }: { outletId: string }) {
  const queryClient = useQueryClient();
  const query = useQuery(shiftSettingsQuery(outletId));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (settings: OutletShiftSettings) =>
      boApi(`/outlets/${outletId}/shift-settings`, UpdateShiftSettingsResponseSchema, {
        method: 'PUT',
        body: UpdateShiftSettingsRequestSchema.encode(settings),
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(shiftSettingsQuery(outletId).queryKey, (old) =>
        old ? { ...old, settings: res.settings } : old,
      );
      setDraft(null);
      setSaved('Setelan shift & kas tersimpan. Berlaku untuk shift berikutnya.');
    },
  });

  if (query.isPending) return <p role="status">Memuat setelan shift…</p>;
  if (query.isError)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="text-sm font-semibold text-danger">
          {commonErrorText(query.error)}
        </p>
        <Button onClick={() => void query.refetch()}>Coba lagi</Button>
      </div>
    );

  const { settings: current, canEdit } = query.data;
  const form = draft ?? draftOf(current);

  const opening = parseShiftRupiah(form.defaultOpeningFloat);
  const tolerance = parseShiftRupiah(form.cashVarianceTolerance);
  const cashOut = parseShiftRupiah(form.cashOutApprovalLimit);
  const delay = parseDelayMinutes(form.dayAutoCloseDelayMinutes);

  const nextSettings: OutletShiftSettings | null =
    opening.value !== null &&
    tolerance.value !== null &&
    cashOut.value !== null &&
    delay.value !== null
      ? {
          defaultOpeningFloat: opening.value,
          cashVarianceTolerance: tolerance.value,
          cashOutApprovalLimit: cashOut.value,
          blindClose: form.blindClose,
          dayAutoCloseDelayMinutes: delay.value,
        }
      : null;

  const dirty = nextSettings !== null && !sameShiftSettings(current, nextSettings);

  const edit = (patch: Partial<Draft>) => {
    setDraft({ ...form, ...patch });
    setSaved(null);
    save.reset();
  };

  return (
    <div className="flex flex-col gap-4">
      <fieldset disabled={!canEdit} className="flex min-w-0 flex-col gap-4 border-0 p-0">
        <legend className="sr-only">Setelan shift &amp; kas</legend>
        {!canEdit && (
          <p role="note" className="rounded-2xl bg-field px-3 py-2 text-sm font-semibold">
            Hanya-baca: setelan shift &amp; kas hanya bisa diubah Owner.
          </p>
        )}

        <p className="rounded-2xl bg-field px-3.5 py-2.5 text-xs font-semibold text-ink-dim">
          Berlaku untuk shift berikutnya: kas awal default diisikan otomatis pada shift baru,
          sementara toleransi selisih, batas kas keluar, dan hitung buta berlaku pada aksi kas
          berikutnya.
        </p>

        <div className="grid gap-4 sm:grid-cols-3">
          <RupiahField
            label="Kas awal default"
            value={form.defaultOpeningFloat}
            error={opening.error}
            help="Terisi otomatis saat kasir membuka shift baru."
            onChange={(v) => {
              edit({ defaultOpeningFloat: v });
            }}
          />
          <RupiahField
            label="Toleransi selisih kas"
            value={form.cashVarianceTolerance}
            error={tolerance.error}
            help="Batas selisih kas saat tutup shift tanpa eskalasi."
            onChange={(v) => {
              edit({ cashVarianceTolerance: v });
            }}
          />
          <RupiahField
            label="Batas kas keluar tanpa persetujuan"
            value={form.cashOutApprovalLimit}
            error={cashOut.error}
            help="Kas keluar di atas nominal ini butuh persetujuan atasan."
            onChange={(v) => {
              edit({ cashOutApprovalLimit: v });
            }}
          />
        </div>

        <div className="flex flex-col gap-1.5 rounded-[22px] border border-field-line bg-card/85 p-4">
          <Switch
            label="Hitung buta saat tutup shift"
            checked={form.blindClose}
            onChange={(blindClose) => {
              edit({ blindClose });
            }}
            className="w-full justify-between"
          />
          <p className="text-xs text-ink-dim">
            Kasir menghitung uang fisik laci tanpa melihat saldo kas menurut sistem terlebih dahulu.
          </p>
        </div>

        <NumberField
          label="Jeda tutup hari otomatis"
          suffix="menit"
          value={form.dayAutoCloseDelayMinutes}
          error={delay.error}
          help={`Waktu tunggu setelah jam tutup hari (0–${String(DAY_AUTO_CLOSE_DELAY_MAX_MINUTES)} menit) sebelum hari usaha ditutup otomatis.`}
          onChange={(v) => {
            edit({ dayAutoCloseDelayMinutes: v });
          }}
        />
      </fieldset>

      {canEdit && (
        <SaveBar
          disabled={!dirty}
          pending={save.isPending}
          saved={saved}
          error={save.error}
          saveLabel="Simpan setelan shift"
          onSave={() => {
            if (nextSettings) save.mutate(nextSettings);
          }}
          onReload={() => {
            setDraft(null);
            save.reset();
            void query.refetch();
          }}
        />
      )}
    </div>
  );
}

export const section: SettingsSection = {
  id: 'shift',
  order: 40,
  title: 'Shift & kas',
  Component: ShiftSettingsForm,
};
