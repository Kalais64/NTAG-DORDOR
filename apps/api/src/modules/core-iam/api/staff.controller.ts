import { Body, Controller, Get, Inject, Post } from '@nestjs/common';
import {
  CreateStaffRequestSchema,
  PERMISSION,
  StaffAdminListResponseSchema,
  StaffSchema,
} from '@seduhin/contracts';
import type { CreateStaffRequest } from '@seduhin/contracts';

import {
  AuthSchemes,
  CurrentBackoffice,
  PermissionScope,
  RequiresPermission,
} from '../../../platform/auth/index.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { StaffAdmin } from '../application/staff-admin.js';

/**
 * CORE_IAM-007: kelola staf. Bearer backoffice, izin `iam.staff.manage` di ≥1 outlet (CORE_IAM-010 `any_outlet`); use case
 * mempersempit sasaran ke outlet tempat izin dipegang. Tenant hanya dari token; staf tenant lain → 404 (RLS).
 */
@Controller('iam/staff')
@AuthSchemes('backoffice')
@RequiresPermission(PERMISSION.iamStaffManage)
@PermissionScope({ scope: 'any_outlet' })
export class StaffController {
  constructor(@Inject(StaffAdmin) private readonly staff: StaffAdmin) {}

  @Get()
  async list(@CurrentBackoffice() p: BackofficePrincipal) {
    return encodeResponse(StaffAdminListResponseSchema, { staff: await this.staff.list(p) });
  }

  @Post()
  async create(
    @CurrentBackoffice() p: BackofficePrincipal,
    @Body(new ZodBody(CreateStaffRequestSchema)) body: CreateStaffRequest,
  ) {
    return encodeResponse(StaffSchema, await this.staff.create(p, body));
  }
}
