import { Controller, Get, Inject, Query, Res } from '@nestjs/common';
import { CatalogExportQuerySchema, PERMISSION } from '@seduhin/contracts';
import type { FastifyReply } from 'fastify';

import {
  AuthSchemes,
  CurrentBackoffice,
  PermissionScope,
  RequiresPermission,
} from '../../../platform/auth/index.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { validationError } from '../../../platform/http/zod.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { exportMenuCsv, exportModifierCsv } from '../application/catalog-export.js';

/**
 * CORE_CATALOG-002: ekspor CSV katalog (`menu.csv` & `modifier.csv`; impor di PR 2/2).
 * Bearer backoffice, izin `catalog.manage`, cakupan `tenant` (penugasan "semua outlet" saja).
 */
@Controller('catalog')
@AuthSchemes('backoffice')
@RequiresPermission(PERMISSION.catalogManage)
@PermissionScope({ scope: 'tenant' })
export class CatalogCsvController {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  private async sendCsv(
    p: BackofficePrincipal,
    query: unknown,
    reply: FastifyReply,
    filename: string,
    fn: typeof exportMenuCsv,
  ): Promise<string> {
    const parsed = CatalogExportQuerySchema.safeParse(query);
    if (!parsed.success) throw validationError(parsed.error);
    const csv = await this.db.withTenant(p.ctx, (tx) => fn(tx, parsed.data.delimiter));
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${filename}"`);
    return csv;
  }

  @Get('export/menu.csv')
  exportMenu(
    @CurrentBackoffice() p: BackofficePrincipal,
    @Query() query: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<string> {
    return this.sendCsv(p, query, reply, 'menu.csv', exportMenuCsv);
  }

  @Get('export/modifier.csv')
  exportModifier(
    @CurrentBackoffice() p: BackofficePrincipal,
    @Query() query: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<string> {
    return this.sendCsv(p, query, reply, 'modifier.csv', exportModifierCsv);
  }
}
