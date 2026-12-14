import {
  countReceiptLines,
  DayCutoffSchema,
  OutletProfileResponseSchema,
  RECEIPT_TEXT_MAX_CHARS,
  RECEIPT_TEXT_MAX_LINES,
  ReceiptTextSchema,
  singleLineText,
  UpdateOutletProfileRequestSchema,
  type OutletProfileResponse,
  type UpdateOutletProfileRequest,
} from '@seduhin/contracts';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';

import { Button } from '../../../components/button';
import { ApiFailure } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { commonErrorText } from '../../../lib/error-text';
import { boApi, boGet } from '../../backoffice-auth/bo-session';
import { Choice, SaveBar } from '../fields';
import { formatBusinessDate, formatReceiptPreview, type ReceiptColumns } from './profile-preview';
import type { SettingsSection } from './registry';

/** `GET /outlets/{outletId}/profile` (CORE_IAM-009); di bawah `['bo']` agar ikut dibuang saat Keluar. */
export const outletProfileQuery = (outletId: string) =>
  queryOptions({
    queryKey: ['bo', 'outlet', outletId, 'profile'] as const,
    queryFn: () => boGet(`/outlets/${outletId}/profile`, OutletProfileResponseSchema),
  });

const NameSchema = singleLineText(80);
const NpwpdSchema = singleLineText(30);
const NpwpdOptionalSchema = singleLineText(30, 0);

const TIMEZONES = [
  ['Asia/Jakarta', 'WIB · Asia/Jakarta'],
  ['Asia/Makassar', 'WITA · Asia/Makassar'],
  ['Asia/Jayapura', 'WIT · Asia/Jayapura'],
] as const;

type OutletTimezone = (typeof TIMEZONES)[number][0];

interface Draft {
  name: string;
  npwpd: string;
  receiptHeader: string;
  receiptFooter: string;
  timezone: OutletTimezone;
  dayCutoff: string;
}

const draftOf = (res: OutletProfileResponse): Draft => ({
  name: res.profile.name,
  npwpd: res.profile.npwpd ?? '',
  receiptHeader: res.profile.receiptHeader,
  receiptFooter: res.profile.receiptFooter,
  timezone: res.profile.timezone,
  dayCutoff: res.dayCutoffNext?.value ?? res.profile.dayCutoff,
});

function nameError(raw: string): string | null {
  if (NameSchema.safeParse(raw).success) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return 'Nama outlet wajib diisi.';
  return trimmed.length > 80
    ? 'Maksimal 80 karakter.'
    : 'Nama outlet harus satu baris tanpa karakter kontrol.';
}

function npwpdError(raw: string): string | null {
  if (raw === '') return null;
  if (NpwpdOptionalSchema.safeParse(raw).success) return null;
  return raw.trim().length > 30
    ? 'Maksimal 30 karakter.'
    : 'NPWPD harus satu baris tanpa karakter kontrol.';
}

function receiptError(raw: string): string | null {
  if (ReceiptTextSchema.safeParse(raw).success) return null;
  if (raw.length > RECEIPT_TEXT_MAX_CHARS)
    return `Maksimal ${String(RECEIPT_TEXT_MAX_CHARS)} karakter.`;
  if (countReceiptLines(raw) > RECEIPT_TEXT_MAX_LINES)
    return `Maksimal ${String(RECEIPT_TEXT_MAX_LINES)} baris (muat di struk 58 mm).`;
  return 'Tidak boleh memuat karakter kontrol (tab/ESC/POS).';
}

function dayCutoffError(raw: string): string | null {
  if (DayCutoffSchema.safeParse(raw).success) return null;
  return 'Isi format JJ:MM antara 00:00–12:00 (mis. 04:00).';
}

function diffOf(res: OutletProfileResponse, form: Draft): UpdateOutletProfileRequest | null {
  const body: UpdateOutletProfileRequest = {};
  const name = NameSchema.parse(form.name);
  if (name !== res.profile.name) body.name = name;

  const npwpdTrimmed = NpwpdOptionalSchema.parse(form.npwpd);
  const npwpd = npwpdTrimmed === '' ? null : NpwpdSchema.parse(form.npwpd);
  if (npwpd !== res.profile.npwpd) body.npwpd = npwpd;

  if (form.receiptHeader !== res.profile.receiptHeader) body.receiptHeader = form.receiptHeader;
  if (form.receiptFooter !== res.profile.receiptFooter) body.receiptFooter = form.receiptFooter;

  if (res.profile.status === 'setup' && form.timezone !== res.profile.timezone)
    body.timezone = form.timezone;

  const baseCutoff = res.dayCutoffNext?.value ?? res.profile.dayCutoff;
  if (form.dayCutoff !== baseCutoff) body.dayCutoff = form.dayCutoff;

  return Object.keys(body).length > 0 ? body : null;
}

function errorText(e: unknown): string {
  if (e instanceof ApiFailure) {
    if (e.error?.code === 'DAY_CUTOFF_RECENTLY_CHANGED') {
      return `Jam tutup hari baru saja berubah. Perubahan berikutnya tersedia mulai ${formatBusinessDate(e.error.details.availableFrom)}.`;
    }
    if (e.code === 'OUTLET_NOT_IN_SETUP') {
      return 'Zona waktu hanya bisa diubah selama outlet berstatus setup.';
    }
  }
  return commonErrorText(e);
}

/** Bagian "Profil & struk" (CORE_IAM-009): nama, NPWPD, teks struk + pratinjau 32/48 kolom, zona, jam tutup hari. */
function OutletProfileForm({ outletId }: { outletId: string }) {
  const id = useId();
  const queryClient = useQueryClient();
  const query = useQuery(outletProfileQuery(outletId));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [cols, setCols] = useState<ReceiptColumns>(32);
  const [saved, setSaved] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (body: UpdateOutletProfileRequest) =>
      boApi(`/outlets/${outletId}/profile`, OutletProfileResponseSchema, {
        method: 'PATCH',
        body: UpdateOutletProfileRequestSchema.encode(body),
      }),
    onSuccess: (res, variables) => {
      queryClient.setQueryData(outletProfileQuery(outletId).queryKey, res);
      setDraft(null);
      if (variables.dayCutoff !== undefined && res.dayCutoffNext) {
        setSaved(
          `Profil tersimpan. Jam tutup hari baru berlaku besok (${formatBusinessDate(res.dayCutoffNext.from)}).`,
        );
      } else {
        setSaved('Profil & teks struk tersimpan.');
      }
    },
  });

  if (query.isPending) return <p role="status">Memuat profil outlet…</p>;
  if (query.isError)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="text-sm font-semibold text-danger">
          {commonErrorText(query.error)}
        </p>
        <Button onClick={() => void query.refetch()}>Coba lagi</Button>
      </div>
    );

  const data = query.data;
  const { profile, dayCutoffNext, canEdit } = data;
  const form = draft ?? draftOf(data);
  const tzLocked = profile.status !== 'setup';

  const errName = nameError(form.name);
  const errNpwpd = npwpdError(form.npwpd);
  const errHeader = receiptError(form.receiptHeader);
  const errFooter = receiptError(form.receiptFooter);
  const errCutoff = dayCutoffError(form.dayCutoff);
  const valid = !errName && !errNpwpd && !errHeader && !errFooter && !errCutoff;
  const pendingPatch = valid ? diffOf(data, form) : null;

  const edit = (patch: Partial<Draft>) => {
    setDraft({ ...form, ...patch });
    setSaved(null);
    save.reset();
  };

  const preview = formatReceiptPreview(
    {
      name: form.name,
      npwpd: form.npwpd,
      receiptHeader: form.receiptHeader,
      receiptFooter: form.receiptFooter,
    },
    cols,
  );

  return (
    <div className="grid gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_340px]">
      <fieldset disabled={!canEdit} className="flex min-w-0 flex-col gap-4 border-0 p-0">
        <legend className="sr-only">Profil &amp; struk outlet</legend>
        {!canEdit && (
          <p role="note" className="rounded-2xl bg-field px-3 py-2 text-sm font-semibold">
            Hanya-baca: profil outlet hanya bisa diubah Owner.
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-name`} className="text-sm font-bold">
              Nama outlet
            </label>
            <input
              id={`${id}-name`}
              type="text"
              autoComplete="off"
              value={form.name}
              aria-invalid={errName !== null}
              aria-describedby={errName ? `${id}-name-err` : undefined}
              onChange={(e) => {
                edit({ name: e.target.value });
              }}
              className="min-h-11 w-full rounded-2xl border border-field-line bg-field px-3 text-base font-semibold text-ink aria-invalid:border-danger disabled:opacity-60"
            />
            {errName && (
              <p id={`${id}-name-err`} className="text-xs font-semibold text-danger">
                {errName}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-npwpd`} className="text-sm font-bold">
              NPWPD
            </label>
            <input
              id={`${id}-npwpd`}
              type="text"
              autoComplete="off"
              placeholder="Opsional"
              value={form.npwpd}
              aria-invalid={errNpwpd !== null}
              aria-describedby={`${id}-npwpd-note`}
              onChange={(e) => {
                edit({ npwpd: e.target.value });
              }}
              className="min-h-11 w-full rounded-2xl border border-field-line bg-field px-3 text-base font-semibold text-ink aria-invalid:border-danger disabled:opacity-60"
            />
            <p
              id={`${id}-npwpd-note`}
              className={cn('text-xs', errNpwpd ? 'font-semibold text-danger' : 'text-ink-dim')}
            >
              {errNpwpd ?? 'Opsional. Kosongkan bila belum terdaftar PB1/PBJT.'}
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor={`${id}-header`} className="text-sm font-bold">
              Teks kepala struk
            </label>
            <span className="text-xs text-ink-dim tabular-nums">
              {form.receiptHeader.length}/{RECEIPT_TEXT_MAX_CHARS} karakter ·{' '}
              {countReceiptLines(form.receiptHeader)}/{RECEIPT_TEXT_MAX_LINES} baris
            </span>
          </div>
          <textarea
            id={`${id}-header`}
            rows={3}
            value={form.receiptHeader}
            aria-invalid={errHeader !== null}
            aria-describedby={errHeader ? `${id}-header-err` : undefined}
            onChange={(e) => {
              edit({ receiptHeader: e.target.value });
            }}
            className="min-h-24 w-full rounded-2xl border border-field-line bg-field px-3 py-2.5 text-sm font-medium text-ink aria-invalid:border-danger disabled:opacity-60"
          />
          {errHeader && (
            <p id={`${id}-header-err`} className="text-xs font-semibold text-danger">
              {errHeader}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor={`${id}-footer`} className="text-sm font-bold">
              Teks kaki struk
            </label>
            <span className="text-xs text-ink-dim tabular-nums">
              {form.receiptFooter.length}/{RECEIPT_TEXT_MAX_CHARS} karakter ·{' '}
              {countReceiptLines(form.receiptFooter)}/{RECEIPT_TEXT_MAX_LINES} baris
            </span>
          </div>
          <textarea
            id={`${id}-footer`}
            rows={3}
            value={form.receiptFooter}
            aria-invalid={errFooter !== null}
            aria-describedby={errFooter ? `${id}-footer-err` : undefined}
            onChange={(e) => {
              edit({ receiptFooter: e.target.value });
            }}
            className="min-h-24 w-full rounded-2xl border border-field-line bg-field px-3 py-2.5 text-sm font-medium text-ink aria-invalid:border-danger disabled:opacity-60"
          />
          {errFooter && (
            <p id={`${id}-footer-err`} className="text-xs font-semibold text-danger">
              {errFooter}
            </p>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-tz`} className="text-sm font-bold">
              Zona waktu
            </label>
            <select
              id={`${id}-tz`}
              value={form.timezone}
              disabled={tzLocked}
              aria-describedby={`${id}-tz-note`}
              onChange={(e) => {
                edit({ timezone: e.target.value as OutletTimezone });
              }}
              className="min-h-11 w-full rounded-2xl border border-field-line bg-field px-3 text-sm font-bold text-ink disabled:cursor-not-allowed disabled:opacity-60"
            >
              {TIMEZONES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <p id={`${id}-tz-note`} className="text-xs text-ink-dim">
              {tzLocked
                ? 'Zona waktu terkunci karena outlet sudah aktif (hanya bisa diubah saat status setup).'
                : 'Dapat diubah selama outlet berstatus setup.'}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-cutoff`} className="text-sm font-bold">
              Jam tutup hari
            </label>
            <input
              id={`${id}-cutoff`}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="04:00"
              value={form.dayCutoff}
              aria-invalid={errCutoff !== null}
              aria-describedby={`${id}-cutoff-note`}
              onChange={(e) => {
                edit({ dayCutoff: e.target.value });
              }}
              className="min-h-11 w-32 rounded-2xl border border-field-line bg-field px-3 text-base font-bold text-ink tabular-nums aria-invalid:border-danger disabled:opacity-60"
            />
            <p
              id={`${id}-cutoff-note`}
              className={cn('text-xs', errCutoff ? 'font-semibold text-danger' : 'text-ink-dim')}
            >
              {errCutoff ??
                'Format JJ:MM (00:00–12:00). Jam tutup hari baru berlaku besok (hari usaha berikutnya).'}
            </p>
          </div>
        </div>

        {dayCutoffNext && (
          <div
            role="group"
            aria-label="Jadwal perubahan jam tutup hari"
            className="rounded-2xl border border-field-line bg-field px-3.5 py-2.5 text-sm font-semibold text-ink"
          >
            Jam tutup hari baru berlaku besok ({formatBusinessDate(dayCutoffNext.from)}):{' '}
            <span className="font-display tabular-nums">{dayCutoffNext.value}</span> (berlaku saat
            ini tetap <span className="font-display tabular-nums">{profile.dayCutoff}</span>).
          </div>
        )}
      </fieldset>

      <aside
        aria-label="Pratinjau struk"
        className="flex min-w-0 flex-col gap-3 self-start rounded-[26px] border border-dashed border-field-line bg-field p-4"
      >
        <div className="flex flex-col gap-2">
          <h3 className="font-display text-[10px] font-bold tracking-[0.11em] text-accent">
            PRATINJAU STRUK · {cols} KOLOM
          </h3>
          <Choice
            label="Lebar struk"
            value={cols}
            options={[
              [32, '32 kolom (58 mm)'],
              [48, '48 kolom (80 mm)'],
            ]}
            onChange={setCols}
          />
        </div>
        <pre className="overflow-x-auto rounded-2xl bg-card p-3 font-mono text-[10px] leading-relaxed text-ink">
          {preview}
        </pre>
      </aside>

      {canEdit && (
        <div className="min-[900px]:col-span-2">
          <SaveBar
            disabled={pendingPatch === null || !valid}
            pending={save.isPending}
            saved={saved}
            error={save.error}
            saveLabel="Simpan profil"
            errorText={errorText}
            onSave={() => {
              if (pendingPatch) save.mutate(pendingPatch);
            }}
            onReload={() => {
              setDraft(null);
              save.reset();
              void query.refetch();
            }}
          />
        </div>
      )}
    </div>
  );
}

export const section: SettingsSection = {
  id: 'profil',
  order: 30,
  title: 'Profil & struk',
  Component: OutletProfileForm,
};
