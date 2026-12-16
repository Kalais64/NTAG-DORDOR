// Server tiruan ekspor & impor CSV katalog (CORE_CATALOG-002) mengikuti `@seduhin/contracts` (`catalog/csv`).
// Bukan sumber kebenaran: serialisasi lock, price_snapshot, audit, dan isolasi tenant diuji di API nyata.
import {
  CatalogExportQuerySchema,
  CatalogImportQuerySchema,
  checkGroupRules,
  CSV_MAX_BYTES,
  CSV_MAX_ERRORS,
  CSV_MAX_ROWS,
  MENU_CSV_COLUMNS,
  MODIFIER_CSV_COLUMNS,
  parseCsv,
  parseCsvBoolean,
  parseCsvInt,
  parseCsvStatus,
  parseRupiahCell,
  PERMISSION,
  toCsv,
  type CatalogImportSummary,
  type CsvRowError,
  type CsvRowErrorCode,
} from '@seduhin/contracts';
import { http, HttpResponse } from 'msw';

import { boCaller } from './backoffice';
import { fail, onReset } from './handlers';

type Row = Record<string, string>;
type Kind = 'modifier' | 'menu';
const toRows = (cols: readonly string[], lines: readonly string[]): Row[] =>
  lines.map((l) => {
    const cells = l.split(',');
    return Object.fromEntries(cols.map((c, i) => [c, cells[i] ?? '']));
  });
const seed = (): Record<Kind, Row[]> => ({
  modifier: toRows(MODIFIER_CSV_COLUMNS, [
    'G10001,Level Es,1,1,1,1,O10001,Normal Ice,0,ya,1,active',
    'G10001,Level Es,1,1,1,1,O10002,Less Ice,0,tidak,2,active',
  ]),
  menu: toRows(MENU_CSV_COLUMNS, [
    'V10001,Kopi,Aren Palm Latte,Regular,32000,ya,ya,ya,G10001,1,active',
    'V10002,Kopi,Aren Palm Latte,Large,38000,tidak,ya,ya,G10001,1,active',
  ]),
});
let store = seed();
let seq = 20000;
onReset(() => {
  store = seed();
  seq = 20000;
});

const nonEmpty = (s: string | undefined, fb: string) => (s && s !== '' ? s : fb);
const RULE_COL: Record<string, string> = {
  ARCHIVED_DEFAULT: 'is_default',
  DEFAULT_EXCEEDS_MAX: 'is_default',
  MAX_QTY_INVALID: 'max_qty_per_option',
  MAX_SELECT_INVALID: 'max_select',
};
const SPEC = {
  modifier: {
    cols: MODIFIER_CSV_COLUMNS,
    key: 'option_code',
    prefix: 'O',
    notFound: 'CODE_NOT_FOUND' as const,
    dup: 'DUPLICATE_CODE' as const,
    price: 'price_delta',
    req: ['group_name', 'option_name'],
    bools: ['is_default'],
    ints: ['min_select', 'max_select', 'max_qty_per_option', 'group_sort', 'option_sort'],
  },
  menu: {
    cols: MENU_CSV_COLUMNS,
    key: 'sku',
    prefix: 'V',
    notFound: 'SKU_NOT_FOUND' as const,
    dup: 'DUPLICATE_SKU' as const,
    price: 'base_price',
    req: ['category', 'product', 'variant'],
    bools: ['is_default_variant', 'taxable', 'requires_preparation'],
    ints: ['sort_order'],
  },
};

const auth = (req: Request) => {
  const c = boCaller(req);
  if (c instanceof Response) return c;
  // CORE_CATALOG-002 AC4 (`@PermissionScope({ scope: 'tenant' })`): Manager per outlet ditolak 403.
  return !c.outlets.some((o) => o.permissions.includes(PERMISSION.catalogManage)) ||
    c.account.manager
    ? fail('FORBIDDEN')
    : c;
};
const queryOf = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

function checkModifierGroups(
  parsed: { row: number; rec: Row }[],
  err: (row: number, column: string, code: CsvRowErrorCode) => void,
) {
  const groups = new Map<string, { row: number; rec: Row }[]>();
  for (const it of parsed) {
    const gk = nonEmpty(it.rec.group_code, `new:${(it.rec.group_name ?? '').toLowerCase()}`);
    groups.set(gk, [...(groups.get(gk) ?? []), it]);
  }
  for (const list of groups.values()) {
    const first = list[0];
    if (!first) continue;
    for (const iss of checkGroupRules({
      minSelect: Number(first.rec.min_select),
      maxSelect: Number(first.rec.max_select),
      maxQtyPerOption: Number(first.rec.max_qty_per_option),
      options: list.map((x) => ({
        code: nonEmpty(x.rec.option_code, String(x.row)),
        isDefault: x.rec.is_default === 'ya',
        status: x.rec.status as 'active' | 'archived',
      })),
    })) {
      const hit =
        list.find((x) => nonEmpty(x.rec.option_code, String(x.row)) === iss.option) ?? first;
      err(hit.row, RULE_COL[iss.code] ?? 'min_select', iss.code);
    }
  }
}

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });

function runImport(kind: Kind, bytes: ArrayBuffer, dryRun: boolean) {
  const s = SPEC[kind];
  if (bytes.byteLength > CSV_MAX_BYTES) return fail('CSV_TOO_LARGE');
  // Sama dengan API (`parseCsvUpload`): byte bukan UTF-8 sah → 400 CSV_HEADER_INVALID, bukan diganti U+FFFD.
  let raw: string;
  try {
    raw = UTF8_FATAL.decode(bytes);
  } catch {
    return fail('CSV_HEADER_INVALID');
  }
  const p = parseCsv(raw);
  if (!p.ok)
    return p.reason === 'EMPTY' || p.row === 1
      ? fail('CSV_HEADER_INVALID')
      : fail('CSV_INVALID', { errors: [{ row: p.row, column: 'csv', code: 'ROW_MALFORMED' }] });
  const idx = new Map(p.headers.map((h, i) => [h, i]));
  if (
    p.headers.length !== s.cols.length ||
    idx.size !== s.cols.length ||
    !s.cols.every((c) => idx.has(c))
  )
    return fail('CSV_HEADER_INVALID');
  if (p.rows.length > CSV_MAX_ROWS) return fail('CSV_TOO_LARGE');

  const errors: CsvRowError[] = [];
  const err = (row: number, column: string, code: CsvRowErrorCode) => {
    if (errors.length < CSV_MAX_ERRORS) errors.push({ row, column, code });
  };
  const existing = new Map(store[kind].map((r) => [r[s.key] ?? '', r]));
  const activeG = new Set(
    store.modifier.filter((r) => r.status === 'active').map((r) => r.group_code),
  );
  const knownG = new Set(store.modifier.map((r) => r.group_code ?? ''));
  const seen = new Set<string>();
  const parsed: { row: number; rec: Row }[] = [];

  for (const { rowNumber: row, cells } of p.rows) {
    if (cells.length !== s.cols.length) {
      err(row, 'csv', 'ROW_MALFORMED');
      continue;
    }
    const rec: Row = Object.fromEntries(
      s.cols.map((c) => [c, (cells[idx.get(c) ?? 0] ?? '').trim()]),
    );
    const k = rec[s.key] ?? '';
    if (k) {
      if (!existing.has(k)) err(row, s.key, s.notFound);
      if (seen.has(k)) err(row, s.key, s.dup);
      seen.add(k);
    }
    if (kind === 'modifier' && rec.group_code && !knownG.has(rec.group_code))
      err(row, 'group_code', 'CODE_NOT_FOUND');
    for (const c of s.req) if (!rec[c]) err(row, c, 'REQUIRED');
    const price = parseRupiahCell(rec[s.price] ?? '');
    if (price === null) err(row, s.price, 'PRICE_INVALID');
    else rec[s.price] = price.toString();
    for (const c of s.bools) {
      const b = parseCsvBoolean(rec[c] ?? '');
      if (b === null) err(row, c, 'BOOLEAN_INVALID');
      else rec[c] = b ? 'ya' : 'tidak';
    }
    for (const c of s.ints) {
      const n = parseCsvInt(rec[c] ?? '');
      if (n === null) err(row, c, 'INTEGER_INVALID');
      else rec[c] = String(n);
    }
    const status = parseCsvStatus(rec.status ?? '');
    if (status === null) err(row, 'status', 'STATUS_INVALID');
    else rec.status = status;
    if (kind === 'menu' && rec.modifier_groups) {
      const codes = rec.modifier_groups
        .split('|')
        .map((x) => x.trim())
        .filter(Boolean);
      if (codes.some((c) => !activeG.has(c))) err(row, 'modifier_groups', 'GROUP_CODE_UNKNOWN');
      rec.modifier_groups = codes.join('|');
    }
    parsed.push({ row, rec });
  }
  if (kind === 'modifier' && errors.length === 0) checkModifierGroups(parsed, err);
  if (errors.length > 0) return fail('CSV_INVALID', { errors });

  const summary: CatalogImportSummary = { created: 0, updated: 0, archived: 0, unchanged: 0 };
  const next = new Map(existing);
  const newG = new Map<string, string>();
  for (const { rec } of parsed) {
    if (kind === 'modifier' && !rec.group_code) {
      const gk = (rec.group_name ?? '').toLowerCase();
      rec.group_code = newG.get(gk) ?? `G${String(++seq)}`;
      newG.set(gk, rec.group_code);
    }
    const key = rec[s.key];
    const prev = key ? existing.get(key) : undefined;
    const code = nonEmpty(key, `${s.prefix}${String(++seq)}`);
    rec[s.key] = code;
    const d = !prev
      ? 'created'
      : s.cols.every((c) => prev[c] === rec[c])
        ? 'unchanged'
        : prev.status === 'active' && rec.status === 'archived'
          ? 'archived'
          : 'updated';
    summary[d] += 1;
    next.set(code, rec);
  }
  const changed = summary.created + summary.updated + summary.archived > 0;
  if (!dryRun && changed) store[kind] = [...next.values()];
  return HttpResponse.json({ applied: !dryRun && changed, summary });
}

export const catalogCsvHandlers = [
  http.get('/api/catalog/export/:file', ({ request, params }) => {
    const c = auth(request);
    if (c instanceof Response) return c;
    const q = CatalogExportQuerySchema.safeParse(queryOf(request));
    if (!q.success) return fail('VALIDATION', { issues: [] });
    const kind: Kind | null =
      params.file === 'modifier.csv' ? 'modifier' : params.file === 'menu.csv' ? 'menu' : null;
    if (!kind) return fail('NOT_FOUND');
    const cols = SPEC[kind].cols;
    return new HttpResponse(
      toCsv([cols, ...store[kind].map((r) => cols.map((col) => r[col] ?? ''))], q.data.delimiter),
      {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${kind}.csv"`,
        },
      },
    );
  }),
  http.post('/api/catalog/import/:kind', async ({ request, params }) => {
    const c = auth(request);
    if (c instanceof Response) return c;
    const q = CatalogImportQuerySchema.safeParse(queryOf(request));
    if (!q.success) return fail('VALIDATION', { issues: [] });
    if (params.kind !== 'modifier' && params.kind !== 'menu') return fail('NOT_FOUND');
    // API hanya memasang parser `text/csv`; media type lain → body bukan Buffer → 400 VALIDATION.
    const essence = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (essence !== 'text/csv')
      return fail('VALIDATION', { issues: [{ path: '', message: 'Content-Type harus text/csv' }] });
    return runImport(params.kind, await request.arrayBuffer(), q.data.dryRun);
  }),
];
