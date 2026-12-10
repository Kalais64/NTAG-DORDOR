import { PERMISSION } from '@seduhin/contracts';

import { grantTo } from '../../core-iam/index.js';
import type { ModuleDefaultPermissions } from '../../core-iam/index.js';

/** Izin bawaan core-pos (E1-seed §Peran & izin, BR-01-6), didaftarkan ke registry core-iam (CORE_IAM-002). */
export const CORE_POS_DEFAULT_PERMISSIONS: ModuleDefaultPermissions = {
  module: 'core-pos',
  grants: [
    ...grantTo(PERMISSION.posOrderCreate, 'owner', 'manager', 'kasir', 'pelayan'),
    ...grantTo(PERMISSION.posPaymentCash, 'owner', 'manager', 'kasir'),
    // CORE_POS-005: ubah setelan pajak & SC outlet; Manager hanya bila operator menambahkannya (G1-11).
    ...grantTo(PERMISSION.posSettingsManage, 'owner'),
  ],
};
