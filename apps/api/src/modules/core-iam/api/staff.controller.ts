import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put } from '@nestjs/common';
import {
  CreateStaffRequestSchema,
  PERMISSION,
  SetStaffPinRequestSchema,
  StaffAdminListResponseSchema,
  StaffParamsSchema,
  StaffSchema,
  UpdateStaffRequestSchema,
} from '@seduhin/contracts';
import type {
  CreateStaffRequest,
  SetStaffPinRequest,
  UpdateStaffRequest,
} from '@seduhin/contracts';

import {
  AuthSchemes,
  CurrentBackoffice,
  PermissionScope,
  RequiresPermission,
} from '../../../platform/auth/index.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { StaffAdmin } from '../application/staff-admin.js';

/** `id` path tak sah = tidak ada (404), dinormalisasi huruf kecil agar cek diri sendiri tidak bisa dielak. */
const staffId = (params: unknown): string => {
  const parsed = StaffParamsSchema.safeParse(params);
  if (!parsed.success) throw new ApiException('NOT_FOUND', 'Staf tidak ditemukan');
  return parsed.data.id;
};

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

  @Patch(':id')
  async update(
    @CurrentBackoffice() p: BackofficePrincipal,
    @Param() params: unknown,
    @Body(new ZodBody(UpdateStaffRequestSchema)) body: UpdateStaffRequest,
  ) {
    return encodeResponse(StaffSchema, await this.staff.update(p, staffId(params), body));
  }

  @Put(':id/pin')
  @HttpCode(204)
  async setPin(
    @CurrentBackoffice() p: BackofficePrincipal,
    @Param() params: unknown,
    @Body(new ZodBody(SetStaffPinRequestSchema)) body: SetStaffPinRequest,
  ): Promise<void> {
    await this.staff.setPin(p, staffId(params), body.pin);
  }
}
