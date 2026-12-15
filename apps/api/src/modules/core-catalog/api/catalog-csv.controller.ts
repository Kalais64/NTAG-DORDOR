import { Controller, Get, HttpCode, Inject, Post, Query, Req, Res } from '@nestjs/common';
import {
  CatalogExportQuerySchema,
  CatalogImportQuerySchema,
  CatalogImportResponseSchema,
  PERMISSION,
} from '@seduhin/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';

import {
  AuthSchemes,
  CurrentBackoffice,
  PermissionScope,
  RequiresPermission,
} from '../../../platform/auth/index.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { encodeResponse, validationError } from '../../../platform/http/zod.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { exportMenuCsv, exportModifierCsv } from '../application/catalog-export.js';
import { importMenuCsv } from '../application/catalog-import-menu.js';
import { importModifierCsv } from '../application/catalog-import-modifier.js';

/**
 * CORE_CATALOG-002: ekspor & impor CSV katalog (`menu.csv` & `modifier.csv`).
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

  private async runImport(
    p: BackofficePrincipal,
    query: unknown,
    req: FastifyRequest,
    fn: typeof importModifierCsv,
  ) {
    const parsed = CatalogImportQuerySchema.safeParse(query);
    if (!parsed.success) throw validationError(parsed.error);
    if (!Buffer.isBuffer(req.body))
      throw new ApiException('VALIDATION', 'Body permintaan harus berupa berkas text/csv', {
        issues: [{ path: '', message: 'Content-Type harus text/csv' }],
      });
    const raw = req.body;
    const result = await this.db.withTenant(p.ctx, (tx) =>
      fn(tx, p.ctx.tenantId, raw, parsed.data.dryRun),
    );
    return encodeResponse(CatalogImportResponseSchema, result);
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

  @Post('import/menu')
  @HttpCode(200)
  importMenu(
    @CurrentBackoffice() p: BackofficePrincipal,
    @Query() query: unknown,
    @Req() req: FastifyRequest,
  ) {
    return this.runImport(p, query, req, importMenuCsv);
  }

  @Post('import/modifier')
  @HttpCode(200)
  importModifier(
    @CurrentBackoffice() p: BackofficePrincipal,
    @Query() query: unknown,
    @Req() req: FastifyRequest,
  ) {
    return this.runImport(p, query, req, importModifierCsv);
  }
}
