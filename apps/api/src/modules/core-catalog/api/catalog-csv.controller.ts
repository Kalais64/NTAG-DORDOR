import { Body, Controller, Get, Header, HttpCode, Inject, Post, Query } from '@nestjs/common';
import {
  CSV_DELIMITER_CHAR,
  CsvExportQuerySchema,
  CsvImportQuerySchema,
  CsvImportResponseSchema,
  PERMISSION,
} from '@seduhin/contracts';

import {
  AuthSchemes,
  CurrentBackoffice,
  PermissionScope,
  RequiresPermission,
} from '../../../platform/auth/index.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { CsvTextBody } from '../../../platform/http/csv-body.js';
import { encodeResponse, validationError } from '../../../platform/http/zod.js';
import { MenuCsv } from '../application/menu-csv.js';

/**
 * CORE_CATALOG-002: ekspor/impor katalog lewat CSV. Bearer backoffice, izin `catalog.manage` cakupan `tenant` (katalog
 * milik tenant, BR-02-1): penugasan per outlet tidak cukup. Tenant hanya dari token; tidak ada `outletId`.
 */
@Controller('catalog')
@AuthSchemes('backoffice')
@RequiresPermission(PERMISSION.catalogManage)
@PermissionScope({ scope: 'tenant' })
export class CatalogCsvController {
  constructor(@Inject(MenuCsv) private readonly menu: MenuCsv) {}

  @Get('export/menu.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="menu.csv"')
  @Header('Cache-Control', 'no-store')
  async exportMenu(@CurrentBackoffice() p: BackofficePrincipal, @Query() query: unknown) {
    const parsed = CsvExportQuerySchema.safeParse(query);
    if (!parsed.success) throw validationError(parsed.error);
    return this.menu.exportCsv(p, CSV_DELIMITER_CHAR[parsed.data.delimiter]);
  }

  @Post('import/menu')
  @HttpCode(200)
  async importMenu(
    @CurrentBackoffice() p: BackofficePrincipal,
    @Query() query: unknown,
    @Body(new CsvTextBody()) body: string,
  ) {
    const parsed = CsvImportQuerySchema.safeParse(query);
    if (!parsed.success) throw validationError(parsed.error);
    return encodeResponse(
      CsvImportResponseSchema,
      await this.menu.importCsv(p, body, parsed.data.dryRun),
    );
  }
}
