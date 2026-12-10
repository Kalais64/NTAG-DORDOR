import { PERMISSION } from '@seduhin/contracts';

import { grantTo } from '../../core-iam/index.js';
import type { ModuleDefaultPermissions } from '../../core-iam/index.js';

/** Izin bawaan core-shift (E1-seed §Peran & izin, BR-01-6), didaftarkan ke registry core-iam (CORE_IAM-002). */
export const CORE_SHIFT_DEFAULT_PERMISSIONS: ModuleDefaultPermissions = {
  module: 'core-shift',
  grants: [
    ...grantTo(PERMISSION.shiftOpen, 'owner', 'manager', 'kasir'),
    // CORE_SHIFT-002: bawaan Owner saja; Manager hanya bila operator menambahkannya (G1-11).
    ...grantTo(PERMISSION.shiftSettingsManage, 'owner'),
  ],
};
