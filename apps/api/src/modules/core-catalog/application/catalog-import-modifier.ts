import { CsvItemNameSchema, MODIFIER_CSV_COLUMNS } from '@seduhin/contracts';
import type {
  CatalogImportResponse,
  CatalogImportSummary,
  CsvRowError,
  ModifierCsvColumn,
  ModifierGroupInput,
  ModifierOptionInput,
  ModifierRuleCode,
} from '@seduhin/contracts';

import { audit } from '../../../platform/audit/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import {
  checkMismatch,
  groupBy,
  parseCsvUpload,
  rowReader,
  throwIfCsvErrors,
} from './catalog-import-parse.js';
import { bumpVersionOnce, lockCatalogWrite } from './catalog-version.js';
import { ModifierWriter } from './modifier-writer.js';
import type { ModifierPlan } from './modifier-writer.js';

/** Satu baris `modifier.csv` yang selnya sah: kolom grup + satu opsi, langsung dalam bentuk input `ModifierWriter`. */
interface ModRow {
  row: number;
  group: Omit<ModifierGroupInput, 'options'>;
  option: ModifierOptionInput;
}

const RULE_COLUMN: Record<ModifierRuleCode, ModifierCsvColumn> = {
  MIN_SELECT_INVALID: 'min_select',
  MAX_SELECT_INVALID: 'max_select',
  MIN_GT_MAX: 'min_select',
  MAX_QTY_INVALID: 'max_qty_per_option',
  DEFAULT_EXCEEDS_MAX: 'is_default',
  MIN_SELECT_UNSATISFIABLE: 'min_select',
  ARCHIVED_DEFAULT: 'is_default',
};
const GROUP_CHECKS: [ModifierCsvColumn, (x: ModRow) => unknown][] = [
  ['group_name', (x) => x.group.name],
  ['min_select', (x) => x.group.minSelect],
  ['max_select', (x) => x.group.maxSelect],
  ['max_qty_per_option', (x) => x.group.maxQtyPerOption],
  ['group_sort', (x) => x.group.sortOrder],
];

/** Kunci kelompok grup: kode terisi, atau nama grup (tanpa beda huruf besar/kecil) untuk grup baru. */
const groupKey = (code: string | undefined, name: string) =>
  code ? `code:${code}` : `new:${name.toLowerCase()}`;

/**
 * Impor `modifier.csv` (CORE_CATALOG-002): validasi sel per baris, lalu `ModifierWriter.plan` (aturan BR-02-3, kode
 * tak dikenal/ganda) yang sama untuk pratinjau & penerapan; versi naik hanya setelah rencana valid dan berubah.
 */
export async function importModifierCsv(
  tx: Tx,
  tenantId: string,
  raw: Buffer,
  dryRun: boolean,
): Promise<CatalogImportResponse> {
  const { sha256, index, rows } = parseCsvUpload(raw, MODIFIER_CSV_COLUMNS);
  if (!dryRun) await lockCatalogWrite(tx);

  const errors: CsvRowError[] = [];
  const validRows: ModRow[] = [];
  // Grup yang memuat baris bergalat tidak direncanakan: aturan BR-02-3 atas grup parsial hanya menambah galat semu.
  const tainted = new Set<string>();
  for (const r of rows) {
    const rd = rowReader(r, index, errors);
    const taint = () => tainted.add(groupKey(rd.raw('group_code'), rd.raw('group_name')));
    if (r.cells.length !== MODIFIER_CSV_COLUMNS.length) {
      errors.push({ row: r.rowNumber, column: 'row', code: 'ROW_MALFORMED' });
      taint();
      continue;
    }
    const startErrs = errors.length;
    const groupCode = rd.code('group_code');
    const name = rd.text('group_name', CsvItemNameSchema);
    const minSelect = rd.reqInt('min_select');
    const maxSelect = rd.reqInt('max_select');
    const maxQtyPerOption = rd.optInt('max_qty_per_option') ?? 1;
    const sortOrder = rd.optInt('group_sort') ?? 0;
    const optionCode = rd.code('option_code');
    const optionName = rd.text('option_name', CsvItemNameSchema);
    const priceDelta = rd.rupiah('price_delta');
    const isDefault = rd.bool('is_default', false);
    const optionSort = rd.optInt('option_sort') ?? 0;
    const status = rd.status('status');
    if (
      errors.length > startErrs ||
      !name ||
      !optionName ||
      minSelect === null ||
      maxSelect === null ||
      priceDelta === null ||
      isDefault === null ||
      !status
    ) {
      taint();
      continue;
    }
    validRows.push({
      row: r.rowNumber,
      group: {
        ...(groupCode ? { code: groupCode } : {}),
        name,
        minSelect,
        maxSelect,
        maxQtyPerOption,
        sortOrder,
      },
      option: {
        ...(optionCode ? { code: optionCode } : {}),
        name: optionName,
        priceDelta,
        isDefault,
        sortOrder: optionSort,
        status,
      },
    });
  }

  const buckets = [...groupBy(validRows, (r) => groupKey(r.group.code, r.group.name))]
    .filter(([key]) => !tainted.has(key))
    .map(([, b]) => b);
  for (const [base, ...rest] of buckets)
    if (base) checkMismatch(base, rest, GROUP_CHECKS, 'GROUP_FIELDS_MISMATCH', errors);
  // Kelompok tidak pernah kosong, jadi `groups` sejajar dengan `buckets` (dipakai `planErrorsToRows`).
  const groups = buckets.flatMap(([base, ...rest]) =>
    base ? [{ ...base.group, options: [base, ...rest].map((r) => r.option) }] : [],
  );
  const plan = await ModifierWriter.plan(tx, { groups, links: [] });
  errors.push(...planErrorsToRows(plan, buckets));
  throwIfCsvErrors(errors);

  const summary: CatalogImportSummary = { created: 0, updated: 0, archived: 0, unchanged: 0 };
  for (const g of plan.groups)
    for (const o of g?.options ?? []) {
      if (!o.before) summary.created++;
      else if (o.before.status === 'active' && o.after.status === 'archived') summary.archived++;
      else if (o.changed || g?.changed) summary.updated++;
      else summary.unchanged++;
    }
  if (dryRun || !plan.changed) return { applied: false, summary };

  await bumpVersionOnce(tx, 'csv_import');
  await ModifierWriter.write(tx, plan);
  await audit.record(tx, {
    action: 'catalog.import',
    entityType: 'tenant',
    entityId: tenantId,
    after: { kind: 'modifier', summary, sha256 },
  });
  return { applied: true, summary };
}

/**
 * Galat `ModifierWriter.plan` → baris CSV asal lewat kode akhir (input atau buatan server) per kelompok/opsi. Galat yang
 * tak terpetakan (tautan produk, kelompok tak dikenal) = galat invarian internal (500, transaksi rollback).
 */
function planErrorsToRows(plan: ModifierPlan, buckets: ModRow[][]): CsvRowError[] {
  const out = new Map<string, CsvRowError>();
  const add = (row: number, column: ModifierCsvColumn, code: CsvRowError['code']) =>
    out.set(`${String(row)}|${column}|${code}`, { row, column, code });
  const bucketOf = new Map(
    buckets.map((rows, i) => [plan.groups[i]?.after.code ?? rows[0]?.group.code, i]),
  );
  for (const e of plan.errors) {
    const i =
      e.productId === undefined && e.group !== undefined ? bucketOf.get(e.group) : undefined;
    const rows = i === undefined ? [] : (buckets[i] ?? []);
    const base = rows[0];
    if (i === undefined || !base)
      throw new Error(`invarian impor modifier: galat rencana tak terpetakan (${e.code})`);
    const code = e.code === 'NOT_FOUND' ? 'CODE_NOT_FOUND' : e.code;
    const ruleCol =
      e.code === 'NOT_FOUND' || e.code === 'DUPLICATE_CODE' ? undefined : RULE_COLUMN[e.code];
    if (e.option !== undefined) {
      const opts = plan.groups[i]?.options;
      const hits = rows.filter((r, j) => (opts?.[j]?.after.code ?? r.option.code) === e.option);
      if (e.code === 'DUPLICATE_CODE') hits.shift();
      for (const r of hits.length ? hits : [base]) add(r.row, ruleCol ?? 'option_code', code);
    } else if (!ruleCol) for (const r of rows) add(r.row, 'group_code', code);
    else {
      const defaults = rows.filter((r) => r.option.status === 'active' && r.option.isDefault);
      const at = e.code === 'DEFAULT_EXCEEDS_MAX' ? defaults.at(-1) : undefined;
      add(at?.row ?? base.row, ruleCol, code);
    }
  }
  return [...out.values()];
}
