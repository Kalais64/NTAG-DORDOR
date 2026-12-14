import { CsvItemNameSchema, MODIFIER_CSV_COLUMNS, checkGroupRules } from '@seduhin/contracts';
import type {
  CatalogImportResponse,
  CatalogImportSummary,
  CsvRowError,
  ModifierCsvColumn,
  ModifierGroupInput,
  ModifierRuleCode,
} from '@seduhin/contracts';

import { audit } from '../../../platform/audit/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { modifierGroup, modifierOption } from '../infra/schema.js';
import {
  checkMismatch,
  groupBy,
  parseCsvUpload,
  rowReader,
  throwIfCsvErrors,
} from './catalog-import-parse.js';
import { bumpVersionOnce, lockCatalogWrite } from './catalog-version.js';
import { ModifierWriter } from './modifier-writer.js';

interface ModRow {
  row: number;
  groupCode?: string;
  groupName: string;
  minSelect: number;
  maxSelect: number;
  maxQtyPerOption: number;
  groupSort: number;
  optionCode?: string;
  optionName: string;
  priceDelta: bigint;
  isDefault: boolean;
  optionSort: number;
  status: 'active' | 'archived';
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

/** Impor `modifier.csv` (CORE_CATALOG-002): pratinjau & penerapan lewat `checkGroupRules` + `ModifierWriter.apply`. */
export async function importModifierCsv(
  tx: Tx,
  tenantId: string,
  raw: Buffer,
  dryRun: boolean,
): Promise<CatalogImportResponse> {
  const { sha256, index, rows } = parseCsvUpload(raw, MODIFIER_CSV_COLUMNS);
  if (!dryRun) await lockCatalogWrite(tx);

  const existingGroups = await tx.select().from(modifierGroup);
  const existingOptions = await tx.select().from(modifierOption);
  const groupByCode = new Map(existingGroups.map((g) => [g.code, g]));
  const optsByGroupId = groupBy(existingOptions, (o) => o.groupId);

  const errors: CsvRowError[] = [];
  const validRows: ModRow[] = [];
  for (const r of rows) {
    if (r.cells.length !== MODIFIER_CSV_COLUMNS.length) {
      errors.push({ row: r.rowNumber, column: 'row', code: 'ROW_MALFORMED' });
      continue;
    }
    const startErrs = errors.length;
    const rd = rowReader(r, index, errors);
    const groupCode = rd.code('group_code');
    if (typeof groupCode === 'string' && !groupByCode.has(groupCode))
      rd.err('group_code', 'CODE_NOT_FOUND');
    const groupName = rd.text('group_name', CsvItemNameSchema);
    const minSelect = rd.reqInt('min_select');
    const maxSelect = rd.reqInt('max_select');
    const maxQtyPerOption = rd.optInt('max_qty_per_option') ?? 1;
    const groupSort = rd.optInt('group_sort') ?? 0;
    const optionCode = rd.code('option_code');
    if (typeof optionCode === 'string' && !rd.raw('group_code'))
      rd.err('option_code', 'CODE_NOT_FOUND');
    const optionName = rd.text('option_name', CsvItemNameSchema);
    const priceDelta = rd.rupiah('price_delta');
    const isDefault = rd.bool('is_default', false);
    const optionSort = rd.optInt('option_sort') ?? 0;
    const status = rd.status('status');
    if (
      errors.length === startErrs &&
      groupName &&
      optionName &&
      minSelect !== null &&
      maxSelect !== null &&
      priceDelta !== null &&
      status
    )
      validRows.push({
        row: r.rowNumber,
        ...(typeof groupCode === 'string' ? { groupCode } : {}),
        groupName,
        minSelect,
        maxSelect,
        maxQtyPerOption,
        groupSort,
        ...(typeof optionCode === 'string' ? { optionCode } : {}),
        optionName,
        priceDelta,
        isDefault: Boolean(isDefault),
        optionSort,
        status,
      });
  }

  const buckets = groupBy(validRows, (r) =>
    r.groupCode ? `code:${r.groupCode}` : `new:${r.groupName.toLowerCase()}`,
  );
  const summary: CatalogImportSummary = { created: 0, updated: 0, archived: 0, unchanged: 0 };
  const groupsToApply: ModifierGroupInput[] = [];
  for (const groupRows of buckets.values()) {
    const base = groupRows[0];
    if (!base) continue;
    checkMismatch(
      base,
      groupRows.slice(1),
      [
        ['group_name', (x) => x.groupName],
        ['min_select', (x) => x.minSelect],
        ['max_select', (x) => x.maxSelect],
        ['max_qty_per_option', (x) => x.maxQtyPerOption],
        ['group_sort', (x) => x.groupSort],
      ],
      'GROUP_FIELDS_MISMATCH',
      errors,
    );
    const beforeGroup = base.groupCode ? groupByCode.get(base.groupCode) : undefined;
    const currentOpts = beforeGroup ? (optsByGroupId.get(beforeGroup.id) ?? []) : [];
    const optByCode = new Map(currentOpts.map((o) => [o.code, o]));
    const seenOpt = new Set<string>();
    const rowByKey = new Map<string, number>();
    for (const r of groupRows) {
      if (r.optionCode === undefined) continue;
      if (seenOpt.has(r.optionCode))
        errors.push({ row: r.row, column: 'option_code', code: 'DUPLICATE_CODE' });
      else seenOpt.add(r.optionCode);
      if (!optByCode.has(r.optionCode))
        errors.push({ row: r.row, column: 'option_code', code: 'CODE_NOT_FOUND' });
    }
    const finalOpts = [
      ...currentOpts
        .filter((o) => !seenOpt.has(o.code))
        .map((o) => ({ code: o.code, isDefault: o.isDefault, status: o.status })),
      ...groupRows.map((r) => {
        const key = r.optionCode ?? `__row:${String(r.row)}`;
        rowByKey.set(key, r.row);
        return { code: key, isDefault: r.isDefault, status: r.status };
      }),
    ];
    const defaultRows = groupRows.filter((r) => r.status === 'active' && r.isDefault);
    for (const e of checkGroupRules({
      minSelect: base.minSelect,
      maxSelect: base.maxSelect,
      maxQtyPerOption: base.maxQtyPerOption,
      options: finalOpts,
    })) {
      const row =
        e.option !== undefined
          ? (rowByKey.get(e.option) ?? base.row)
          : e.code === 'DEFAULT_EXCEEDS_MAX'
            ? (defaultRows.at(-1)?.row ?? base.row)
            : base.row;
      errors.push({ row, column: RULE_COLUMN[e.code], code: e.code });
    }
    const finalStatus = finalOpts.some((o) => o.status === 'active') ? 'active' : 'archived';
    const groupChanged =
      beforeGroup?.name !== base.groupName ||
      beforeGroup.minSelect !== base.minSelect ||
      beforeGroup.maxSelect !== base.maxSelect ||
      beforeGroup.maxQtyPerOption !== base.maxQtyPerOption ||
      beforeGroup.sortOrder !== base.groupSort ||
      beforeGroup.status !== finalStatus;
    for (const r of groupRows) {
      if (r.optionCode === undefined) {
        summary.created++;
        continue;
      }
      const before = optByCode.get(r.optionCode);
      if (!before) continue;
      const optChanged =
        before.name !== r.optionName ||
        before.priceDelta !== r.priceDelta ||
        before.isDefault !== r.isDefault ||
        before.sortOrder !== r.optionSort ||
        before.status !== r.status;
      if (before.status === 'active' && r.status === 'archived') summary.archived++;
      else if (optChanged || groupChanged) summary.updated++;
      else summary.unchanged++;
    }
    groupsToApply.push({
      ...(base.groupCode === undefined ? {} : { code: base.groupCode }),
      name: base.groupName,
      minSelect: base.minSelect,
      maxSelect: base.maxSelect,
      maxQtyPerOption: base.maxQtyPerOption,
      sortOrder: base.groupSort,
      options: groupRows.map((r) => ({
        ...(r.optionCode === undefined ? {} : { code: r.optionCode }),
        name: r.optionName,
        priceDelta: r.priceDelta,
        isDefault: r.isDefault,
        sortOrder: r.optionSort,
        status: r.status,
      })),
    });
  }

  throwIfCsvErrors(errors);
  if (dryRun || summary.created + summary.updated + summary.archived === 0)
    return { applied: false, summary };

  await bumpVersionOnce(tx, 'csv_import');
  const res = await ModifierWriter.apply(tx, { groups: groupsToApply, links: [] });
  const firstErr = res.errors[0];
  if (firstErr)
    throw new ApiException('CSV_INVALID', 'Validasi modifier gagal', {
      errors: [
        {
          row: 2,
          column: 'group_code',
          code: firstErr.code === 'NOT_FOUND' ? 'CODE_NOT_FOUND' : firstErr.code,
        },
      ],
    });
  await audit.record(tx, {
    action: 'catalog.import',
    entityType: 'tenant',
    entityId: tenantId,
    after: { kind: 'modifier', summary, sha256 },
  });
  return { applied: true, summary };
}
