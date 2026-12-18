import { RequireBackoffice } from '../../features/backoffice-auth/backoffice-home';
import { CatalogPage } from '../../features/catalog-csv/catalog-page';

/** `/backoffice/catalog` (CORE_CATALOG-002): ekspor & impor CSV katalog, butuh sesi backoffice. */
export const CATALOG_PATH = '/backoffice/catalog';

export const CatalogRoute = () => (
  <RequireBackoffice>
    <CatalogPage />
  </RequireBackoffice>
);
