import {
  CSV_MAX_BYTES,
  CSV_MAX_ERRORS,
  PERMISSION,
  type CatalogImportSummary,
  type CsvDelimiter,
  type CsvRowError,
} from '@seduhin/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useRef, useState, type ChangeEvent, type ReactNode } from 'react';

import { Button } from '../../components/button';
import { Shell } from '../../components/shell';
import { ApiFailure } from '../../lib/api';
import { cn } from '../../lib/cn';
import { commonErrorText } from '../../lib/error-text';
import { boMeQuery } from '../backoffice-auth/backoffice-home';
import { Notice } from '../outlet-settings/settings-page';
import {
  csvErrorText,
  exportCatalogCsv,
  extractRowErrors,
  importCatalogCsv,
  readFileText,
  readSavedDelimiter,
  ROW_ERROR_TEXT,
  saveDelimiter,
  triggerCsvDownload,
  type CatalogCsvKind,
} from './catalog-api';

const DELIMS: readonly [CsvDelimiter, string][] = [
  ['semicolon', 'Excel Indonesia (;)'],
  ['comma', 'Google Sheets (,)'],
];
const META = {
  modifier: [
    'Langkah 1',
    'Modifier (modifier.csv)',
    'modifier.csv',
    'Grup & opsi modifier (mis. Gula, Level Es). Kosongkan kode untuk menambah baru.',
  ],
  menu: [
    'Langkah 2',
    'Menu (menu.csv)',
    'menu.csv',
    'Kategori, produk, varian, harga, dan tautan grup modifier. Kosongkan sku untuk varian baru.',
  ],
} as const;
const SUMMARY_LABELS = [
  ['created', 'Dibuat'],
  ['updated', 'Diubah'],
  ['archived', 'Diarsipkan'],
  ['unchanged', 'Dilewati'],
] as const;

type Stage =
  | { kind: 'idle' }
  | { kind: 'checking'; file: string }
  | { kind: 'ready' | 'applying'; file: string; csv: string; summary: CatalogImportSummary }
  | { kind: 'errors'; file: string; errors: CsvRowError[] }
  | { kind: 'failed'; file: string; message: string }
  | { kind: 'applied'; file: string; applied: boolean; summary: CatalogImportSummary };

/** `/backoffice/catalog` (CORE_CATALOG-002 AC5): unduh/unggah CSV, pratinjau dryRun + galat baris, terapkan. */
export function CatalogPage() {
  const me = useQuery(boMeQuery);
  const [delimiter, setDelimiter] = useState<CsvDelimiter>(readSavedDelimiter);
  const canManage = !!me.data?.outlets.some((o) =>
    o.permissions.includes(PERMISSION.catalogManage),
  );

  let body: ReactNode;
  if (me.isPending) body = <Notice>Memuat katalog…</Notice>;
  else if (me.isError)
    body = (
      <>
        <Notice alert>{commonErrorText(me.error)}</Notice>
        <Button className="mx-auto mt-3" onClick={() => void me.refetch()}>
          Coba lagi
        </Button>
      </>
    );
  else if (!canManage)
    body = (
      <Notice alert>
        Akun ini tidak punya izin mengelola katalog. Minta Owner menambahkannya.
      </Notice>
    );
  else
    body = (
      <div className="mx-auto mt-2 flex w-full max-w-4xl flex-col gap-3.5">
        <section
          aria-labelledby="katalog-format"
          className="glass-panel flex flex-col gap-3 rounded-[28px] p-5"
        >
          <h2
            id="katalog-format"
            className="font-display text-xs font-bold tracking-[0.1em] text-ink-dim uppercase"
          >
            Format & urutan impor
          </h2>
          <p className="text-sm text-ink-dim">
            Urutan impor: unggah <strong>modifier dulu, lalu menu</strong> agar kode grup modifier
            tersedia saat ditautkan ke produk. Item yang tidak ada di berkas tidak dihapus.
          </p>
          <div role="radiogroup" aria-label="Format pemisah CSV" className="flex flex-wrap gap-2">
            {DELIMS.map(([value, label]) => (
              <Button
                key={value}
                role="radio"
                aria-checked={delimiter === value}
                variant={delimiter === value ? 'primary' : 'glass'}
                onClick={() => {
                  setDelimiter(value);
                  saveDelimiter(value);
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        </section>
        <CsvSection kind="modifier" delimiter={delimiter} />
        <CsvSection kind="menu" delimiter={delimiter} />
      </div>
    );

  return (
    <Shell
      app="BACKOFFICE"
      title="Katalog"
      actions={
        <Link
          to="/backoffice"
          className="inline-flex min-h-11 items-center rounded-full px-4 text-sm font-bold text-ink-dim hover:bg-field"
        >
          Dasbor
        </Link>
      }
    >
      {body}
    </Shell>
  );
}

function CsvSection({ kind, delimiter }: { kind: CatalogCsvKind; delimiter: CsvDelimiter }) {
  const [step, title, fileName, hint] = META[kind];
  const inputId = useId();
  const reqId = useRef(0);
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });

  const onDownload = async () => {
    setBusy(true);
    setErrMsg(null);
    try {
      const { filename, bytes } = await exportCatalogCsv(kind, delimiter);
      triggerCsvDownload(filename, bytes);
    } catch (e) {
      setErrMsg(csvErrorText(e, kind));
    } finally {
      setBusy(false);
    }
  };

  const onPickFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!file) return;
    const id = ++reqId.current;
    setErrMsg(null);
    if (file.size > CSV_MAX_BYTES) {
      setStage({
        kind: 'failed',
        file: file.name,
        message: csvErrorText(new ApiFailure(413, null, 'CSV_TOO_LARGE'), kind),
      });
      return;
    }
    setStage({ kind: 'checking', file: file.name });
    try {
      const csv = await readFileText(file);
      const res = await importCatalogCsv(kind, csv, true);
      if (reqId.current === id)
        setStage({ kind: 'ready', file: file.name, csv, summary: res.summary });
    } catch (err) {
      if (reqId.current !== id) return;
      const errors = extractRowErrors(err);
      setStage(
        errors
          ? { kind: 'errors', file: file.name, errors }
          : { kind: 'failed', file: file.name, message: csvErrorText(err, kind) },
      );
    }
  };

  const onApply = async () => {
    if (stage.kind !== 'ready') return;
    const prev = stage;
    setErrMsg(null);
    setStage({ ...prev, kind: 'applying' });
    try {
      const res = await importCatalogCsv(kind, prev.csv, false);
      setStage({ kind: 'applied', file: prev.file, applied: res.applied, summary: res.summary });
    } catch (err) {
      const errors = extractRowErrors(err);
      if (errors) setStage({ kind: 'errors', file: prev.file, errors });
      else {
        setErrMsg(csvErrorText(err, kind));
        setStage(prev);
      }
    }
  };

  const summaryTitle =
    stage.kind === 'applied'
      ? stage.applied
        ? `Katalog dari ${stage.file} berhasil diterapkan.`
        : `Selesai (${stage.file}): tidak ada perubahan baru.`
      : stage.kind === 'ready' || stage.kind === 'applying'
        ? `Pratinjau ${stage.file} — tanpa galat, siap diterapkan.`
        : null;

  return (
    <section
      aria-labelledby={`katalog-${kind}`}
      className="glass-panel flex flex-col gap-3 rounded-[28px] p-5"
    >
      <div>
        <p className="font-display text-[11px] font-bold tracking-[0.1em] text-accent uppercase">
          {step}
        </p>
        <h2 id={`katalog-${kind}`} className="text-base font-bold">
          {title}
        </h2>
        <p className="mt-0.5 text-sm text-ink-dim">{hint}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={() => void onDownload()}>
          {busy ? 'Mengunduh…' : `Unduh ${fileName}`}
        </Button>
        <div className="relative inline-flex">
          <input
            id={inputId}
            type="file"
            accept=".csv,text/csv"
            disabled={stage.kind === 'applying'}
            onChange={(ev) => void onPickFile(ev)}
            className="peer sr-only"
          />
          <label
            htmlFor={inputId}
            className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full border border-field-line bg-chip px-4 text-sm font-bold text-ink peer-focus-visible:outline-[3px] peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--sd-focus)] peer-disabled:pointer-events-none peer-disabled:opacity-40"
          >
            Unggah {fileName}
          </label>
        </div>
        <Button variant="primary" disabled={stage.kind !== 'ready'} onClick={() => void onApply()}>
          {stage.kind === 'applying' ? 'Menerapkan…' : 'Terapkan'}
        </Button>
      </div>
      {errMsg && (
        <p role="alert" className="text-sm font-semibold text-danger">
          {errMsg}
        </p>
      )}
      {stage.kind === 'checking' && (
        <p role="status" className="text-sm font-semibold text-ink-dim">
          Memeriksa {stage.file}…
        </p>
      )}
      {stage.kind === 'failed' && (
        <p role="alert" className="text-sm font-semibold text-danger">
          {stage.file}: {stage.message}
        </p>
      )}
      {summaryTitle && 'summary' in stage && (
        <div
          role="status"
          className={cn(
            'flex flex-col gap-2 rounded-2xl border bg-card p-3.5',
            stage.kind === 'applied' ? 'border-accent' : 'border-field-line',
          )}
        >
          <p className={cn('text-sm font-bold', stage.kind === 'applied' && 'text-accent')}>
            {summaryTitle}
          </p>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {SUMMARY_LABELS.map(([k, label]) => (
              <div key={k} className="rounded-xl border border-field-line bg-field px-3 py-2">
                <dt className="text-xs font-semibold text-ink-dim">{label}</dt>
                <dd className="font-display text-lg font-bold tabular-nums">{stage.summary[k]}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {stage.kind === 'errors' && (
        <div className="flex flex-col gap-2">
          <p role="alert" className="text-sm font-semibold text-danger">
            Ditemukan {stage.errors.length} galat pada {stage.file}. Perbaiki berkas lalu unggah
            ulang.
            {stage.errors.length >= CSV_MAX_ERRORS &&
              ` Menampilkan ${String(CSV_MAX_ERRORS)} galat pertama.`}
          </p>
          <div className="overflow-x-auto rounded-2xl border border-field-line bg-card">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-field-line text-xs text-ink-dim uppercase">
                  <th className="px-3 py-2">Baris</th>
                  <th className="px-3 py-2">Kolom</th>
                  <th className="px-3 py-2">Kode</th>
                  <th className="px-3 py-2">Keterangan</th>
                </tr>
              </thead>
              <tbody>
                {stage.errors.map((e, i) => (
                  <tr
                    key={`${String(e.row)}-${e.column}-${e.code}-${String(i)}`}
                    className="border-t border-field-line"
                  >
                    <td className="px-3 py-2 font-bold tabular-nums">{e.row}</td>
                    <td className="px-3 py-2 font-mono text-xs">{e.column}</td>
                    <td className="px-3 py-2 font-mono text-xs font-bold text-danger">{e.code}</td>
                    <td className="px-3 py-2">{ROW_ERROR_TEXT[e.code]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
