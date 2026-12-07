import { Module } from '@nestjs/common';

import { USER_STATUS_PORT } from '../../platform/auth/index.js';
import { PinAuthController } from './api/pin-auth.controller.js';
import { AuthSessions } from './application/auth-sessions.js';
import { PinLogin } from './application/pin-login.js';
import { StaffDirectory } from './application/staff-directory.js';
import { UserStatusAdapter } from './infra/user-status.adapter.js';

/**
 * Modul inti core-iam (E1: login PIN kasir + daftar staf outlet, CORE_IAM-001; sesi refresh token PLATFORM-005) dan
 * penyedia `UserStatusPort` untuk AuthGuard (CORE_IAM-003).
 */
@Module({
  controllers: [PinAuthController],
  providers: [
    AuthSessions,
    PinLogin,
    StaffDirectory,
    UserStatusAdapter,
    { provide: USER_STATUS_PORT, useExisting: UserStatusAdapter },
  ],
  exports: [USER_STATUS_PORT],
})
export class CoreIamModule {}
