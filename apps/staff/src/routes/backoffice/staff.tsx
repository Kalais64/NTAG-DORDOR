import { RequireBackoffice } from '../../features/backoffice-auth/backoffice-home';
import { StaffPage } from '../../features/staff/staff-page';

/** `/backoffice/staff` (CORE_IAM-007): kelola staf, butuh sesi backoffice. */
export const STAFF_PATH = '/backoffice/staff';

export const StaffRoute = () => (
  <RequireBackoffice>
    <StaffPage />
  </RequireBackoffice>
);
