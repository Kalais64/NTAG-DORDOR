import { PERMISSION } from '@seduhin/contracts';

import { grantTo } from '../../core-iam/index.js';
import type { ModuleDefaultPermissions } from '../../core-iam/index.js';

/** Izin bawaan core-catalog (CORE_CATALOG-002), didaftarkan ke registry core-iam (CORE_IAM-002). */
export const CORE_CATALOG_DEFAULT_PERMISSIONS: ModuleDefaultPermissions = {
  module: 'core-catalog',
  grants: [...grantTo(PERMISSION.catalogManage, 'owner', 'manager')],
};
