import { Module } from '@nestjs/common';

import { PinAuthController } from './api/pin-auth.controller.js';
import { PinLogin } from './application/pin-login.js';
import { StaffDirectory } from './application/staff-directory.js';

/** Modul inti core-iam (E1: login PIN kasir + daftar staf outlet, CORE_IAM-001). */
@Module({
  controllers: [PinAuthController],
  providers: [PinLogin, StaffDirectory],
})
export class CoreIamModule {}
