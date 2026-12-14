import { PERMISSION } from '@seduhin/contracts';

import { grantTo } from '../../core-iam/index.js';
import type { ModuleDefaultPermissions } from '../../core-iam/index.js';

/** Izin bawaan core-catalog (CORE_CATALOG-002; Owner & Manager, scope tenant). */
export const CORE_CATALOG_DEFAULT_PERMISSIONS: ModuleDefaultPermissions = {
  module: 'core-catalog',
  grants: [...grantTo(PERMISSION.catalogManage, 'owner', 'manager')],
};
