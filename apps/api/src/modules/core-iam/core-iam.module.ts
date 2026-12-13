import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import {
  OUTLET_RESOLVER_PORT,
  PERMISSION_PORT,
  USER_STATUS_PORT,
} from '../../platform/auth/index.js';
import { BackofficeAuthController } from './api/backoffice-auth.controller.js';
import { OutletProfileController } from './api/outlet-profile.controller.js';
import { PasswordChangeController } from './api/password-change.controller.js';
import { PinAuthController } from './api/pin-auth.controller.js';
import { PinUnlockController } from './api/pin-unlock.controller.js';
import { StaffController } from './api/staff.controller.js';
import { AuthSessions } from './application/auth-sessions.js';
import { BackofficeLogin } from './application/backoffice-login.js';
import { BackofficeMe } from './application/backoffice-me.js';
import { OutletProfileService } from './application/outlet-profile.js';
import { PasswordChange } from './application/password-change.js';
import { PinLogin } from './application/pin-login.js';
import { PinUnlock } from './application/pin-unlock.js';
import { StaffAdmin } from './application/staff-admin.js';
import { StaffDirectory } from './application/staff-directory.js';
import { buildPermissionRegistry } from './domain/default-roles.js';
import type { ModuleDefaultPermissions } from './domain/default-roles.js';
import { OutletResolverAdapter } from './infra/outlet-resolver.adapter.js';
import { PERMISSION_REGISTRY, PermissionAdapter } from './infra/permission.adapter.js';
import { UserStatusAdapter } from './infra/user-status.adapter.js';

/**
 * Modul inti core-iam (E1: login PIN kasir + daftar staf outlet, CORE_IAM-001; sesi refresh token PLATFORM-005),
 * ganti kata sandi (CORE_IAM-006), kelola staf (CORE_IAM-007), profil outlet & teks struk (CORE_IAM-009), penyedia `UserStatusPort` (CORE_IAM-003), `PermissionPort` dan `OutletResolverPort` (CORE_IAM-010) untuk AuthGuard.
 * `forRoot` menerima izin bawaan semua modul dari akar komposisi (CORE_IAM-002); registry tidak sah → app gagal start.
 */
@Module({})
export class CoreIamModule {
  static forRoot(modules: readonly ModuleDefaultPermissions[]): DynamicModule {
    return {
      module: CoreIamModule,
      controllers: [
        PinAuthController,
        PinUnlockController,
        BackofficeAuthController,
        PasswordChangeController,
        OutletProfileController,
        StaffController,
      ],
      providers: [
        AuthSessions,
        BackofficeLogin,
        BackofficeMe,
        OutletProfileService,
        PasswordChange,
        PinLogin,
        PinUnlock,
        StaffAdmin,
        StaffDirectory,
        UserStatusAdapter,
        { provide: USER_STATUS_PORT, useExisting: UserStatusAdapter },
        { provide: PERMISSION_REGISTRY, useFactory: () => buildPermissionRegistry(modules) },
        PermissionAdapter,
        { provide: PERMISSION_PORT, useExisting: PermissionAdapter },
        OutletResolverAdapter,
        { provide: OUTLET_RESOLVER_PORT, useExisting: OutletResolverAdapter },
      ],
      exports: [USER_STATUS_PORT, PERMISSION_PORT, OUTLET_RESOLVER_PORT, PERMISSION_REGISTRY],
    };
  }
}
