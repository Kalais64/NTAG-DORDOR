// CORE_CATALOG-002: harness HTTP ekspor/impor CSV (app lengkap, role app + RLS, token backoffice asli) di atas seed E1.
import { CsvImportResponseSchema, MENU_CSV_COLUMNS, parseCsv, toCsv } from '@seduhin/contracts';
import type { CsvDelimiter } from '@seduhin/contracts';
import { ApiErrorSchema } from '@seduhin/contracts';

import type pg from 'pg';

import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { trail } from './catalog-modifier-support.js';
import { startStaffHarness } from './staff-support.js';
import type { StaffHarness, Who } from './staff-support.js';

export { I, andi, mila, rina } from './staff-support.js';
export type { StaffHarness, Who } from './staff-support.js';

export interface CsvRes {
  statusCode: number;
  body: string;
  headers: Record<string, unknown>;
  json(): unknown;
}

export interface CsvHarness extends StaffHarness {
  /** Ekspor `menu.csv` sebagai `who`. */
  exportMenu(who: Who, delimiter?: 'comma' | 'semicolon'): Promise<CsvRes>;
  /** Impor `menu.csv` (`text/csv`) sebagai `who`. */
  importMenu(who: Who, text: string, dryRun?: boolean): Promise<CsvRes>;
}

export async function startCsvHarness(): Promise<CsvHarness> {
  const x = await startStaffHarness();
  await seedE1Part2(x.h.tenantDb);
  const tokens = x.app.get(TokenService);
  const send = async (who: Who, method: 'GET' | 'POST', url: string, text?: string) => {
    const access = await tokens.signBackofficeAccess({
      sub: who.user,
      tid: who.tenant,
      aid: uuidv7(),
    });
    return x.app
      .getHttpAdapter()
      .getInstance()
      .inject({
        method,
        url: `/api${url}`,
        headers: {
          authorization: `Bearer ${access}`,
          ...(text === undefined ? {} : { 'content-type': 'text/csv; charset=utf-8' }),
        },
        ...(text === undefined ? {} : { payload: text }),
      })
      .then((r): CsvRes => ({
        statusCode: r.statusCode,
        body: r.body,
        headers: r.headers,
        json: () => r.json(),
      }));
  };
  return {
    ...x,
    exportMenu: (who, delimiter = 'comma') =>
      send(who, 'GET', `/catalog/export/menu.csv?delimiter=${delimiter}`),
    importMenu: (who, text, dryRun = false) =>
      send(who, 'POST', `/catalog/import/menu?dryRun=${String(dryRun)}`, text),
  };
}

export const errorOf = (res: CsvRes) => {
  const e = ApiErrorSchema.parse(res.json());
  return [res.statusCode, e.code] as const;
};
export const summaryOf = (res: CsvRes) => CsvImportResponseSchema.parse(res.json());

/** Isi CSV hasil ekspor → baris (header + data) sebagai larik sel, siap diubah lalu `rowsToCsv`. */
export function rowsOf(csv: string): string[][] {
  const p = parseCsv(csv);
  return [p.header, ...p.rows.map((r) => r.cells)];
}
export const rowsToCsv = (rows: string[][], delimiter: CsvDelimiter = ',') =>
  toCsv(rows, delimiter);

/** Nomor kolom `menu.csv` menurut nama. */
export const col = (name: (typeof MENU_CSV_COLUMNS)[number]) => MENU_CSV_COLUMNS.indexOf(name);

/** Baris `menu.csv` baru (tanpa sku) dengan default wajar. */
export const menuRow = (
  category: string,
  product: string,
  variant: string,
  price: string,
  extra: Partial<Record<(typeof MENU_CSV_COLUMNS)[number], string>> = {},
): string[] =>
  MENU_CSV_COLUMNS.map(
    (c) =>
      ({
        sku: '',
        category,
        product,
        variant,
        base_price: price,
        is_default_variant: '',
        taxable: 'ya',
        requires_preparation: 'ya',
        modifier_groups: '',
        sort_order: '',
        status: 'active',
        ...extra,
      })[c],
  );

/** Jejak katalog satu tenant (versi, snapshot, event, audit); selalu ada barisnya. */
export async function trailOf(admin: pg.Client, tenant: string) {
  const t = await trail(admin, tenant);
  if (!t) throw new Error('jejak katalog kosong');
  return t;
}
