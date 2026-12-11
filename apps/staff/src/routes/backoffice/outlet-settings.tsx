import { useParams } from '@tanstack/react-router';

import { RequireBackoffice } from '../../features/backoffice-auth/backoffice-home';
import { OutletSettingsPage } from '../../features/outlet-settings/settings-page';

/** Path route setelan outlet (CORE_POS-005); bagian baru ditambah di `features/outlet-settings/sections/`. */
export const OUTLET_SETTINGS_PATH = '/backoffice/outlets/$outletId/settings';

/** `/backoffice/outlets/:outletId/settings`: butuh sesi backoffice; ganti outlet = halaman baru (state bagian direset). */
export function OutletSettingsRoute() {
  const { outletId } = useParams({ from: OUTLET_SETTINGS_PATH });
  return (
    <RequireBackoffice>
      <OutletSettingsPage outletId={outletId} />
    </RequireBackoffice>
  );
}
