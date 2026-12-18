import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Navigate,
  Outlet,
  redirect,
  type RouterHistory,
} from '@tanstack/react-router';
import { useEffect, type ReactNode } from 'react';

import { LoginPage } from './features/auth/login-page';
import { StaffPinPage } from './features/auth/staff-pin-page';
import { AccountPasswordPage } from './features/backoffice-auth/account-password-page';
import { BackofficeHome, RequireBackoffice } from './features/backoffice-auth/backoffice-home';
import { BackofficeLoginPage } from './features/backoffice-auth/login-page';
import { CashierPage } from './features/order/cashier-page';
import { OpenShiftPage } from './features/shift/open-shift-page';
import { CATALOG_PATH, CatalogRoute } from './routes/backoffice/catalog';
import { OUTLET_SETTINGS_PATH, OutletSettingsRoute } from './routes/backoffice/outlet-settings';
import { STAFF_PATH, StaffRoute } from './routes/backoffice/staff';
import { CATALOG_KEY } from './features/order/use-catalog';
import { useRealtimeSync } from './features/realtime/realtime-sync';
import { SHIFT_KEY, useCurrentShift } from './features/shift/use-current-shift';
import { session, useSession } from './lib/session';

/** Halaman yang butuh login PIN. 401 di mana pun mengosongkan sesi → kembali ke layar PIN. */
function RequireSession({ children }: { children: ReactNode }) {
  return useSession() ? children : <Navigate to="/pos/login" />;
}

/** Kasir wajib punya shift `open` di perangkat ini (CORE_SHIFT-001). */
function RequireShift({ children }: { children: ReactNode }) {
  const current = useCurrentShift();
  if (current.isPending) return null;
  return current.data?.shift ? children : <Navigate to="/pos/shift/open" />;
}

/**
 * Sesi PIN berakhir → buang cache milik token itu (shift, katalog) tanpa refetch. Ditolak server (401: token
 * habis atau staf dinonaktifkan/dicabut, CORE_IAM-003) → daftar staf diambil ulang agar nama itu hilang.
 * Keranjang (IndexedDB) tidak disentuh.
 */
function SessionCacheReset() {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      session.subscribe(() => {
        if (session.get()) return;
        for (const queryKey of [SHIFT_KEY, CATALOG_KEY]) queryClient.removeQueries({ queryKey });
        if (session.ended() === 'rejected') queryClient.removeQueries({ queryKey: ['staff'] });
      }),
    [queryClient],
  );
  useRealtimeSync();
  return <Outlet />;
}

const root = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: SessionCacheReset,
  notFoundComponent: () => <Navigate to="/pos" />,
});

const routes = [
  createRoute({
    getParentRoute: () => root,
    path: '/',
    beforeLoad: () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- pola redirect TanStack Router
      throw redirect({ to: '/pos' });
    },
  }),
  // Hanya dev / VITE_DEV_DEVICE=1; kondisi ditulis langsung agar build produksi membuang halaman ini.
  ...(import.meta.env.DEV || import.meta.env.VITE_DEV_DEVICE === '1'
    ? [
        createRoute({
          getParentRoute: () => root,
          path: '/pos/dev-device',
          component: lazyRouteComponent(() => import('./features/auth/device-page'), 'DevicePage'),
        }),
      ]
    : []),
  createRoute({ getParentRoute: () => root, path: '/pos/login', component: LoginPage }),
  // CORE_IAM-005: backoffice (akun global email + sandi), terpisah dari sesi PIN POS.
  createRoute({
    getParentRoute: () => root,
    path: '/backoffice/login',
    component: BackofficeLoginPage,
  }),
  createRoute({
    getParentRoute: () => root,
    path: '/backoffice',
    component: () => (
      <RequireBackoffice>
        <BackofficeHome />
      </RequireBackoffice>
    ),
  }),
  // CORE_IAM-006: ganti kata sandi sukarela dari menu akun backoffice.
  createRoute({
    getParentRoute: () => root,
    path: '/backoffice/account/password',
    component: () => (
      <RequireBackoffice>
        <AccountPasswordPage />
      </RequireBackoffice>
    ),
  }),
  // CORE_POS-005: kerangka setelan outlet (bagian dari registry `features/outlet-settings/sections/`).
  createRoute({
    getParentRoute: () => root,
    path: OUTLET_SETTINGS_PATH,
    component: OutletSettingsRoute,
  }),
  // CORE_IAM-007: kelola staf backoffice.
  createRoute({ getParentRoute: () => root, path: STAFF_PATH, component: StaffRoute }),
  // CORE_CATALOG-002: katalog CSV (unduh, unggah, pratinjau, terapkan).
  createRoute({ getParentRoute: () => root, path: CATALOG_PATH, component: CatalogRoute }),
  // CORE_IAM-002 AC6: status PIN staf + buka kunci (tanpa syarat shift; Manager bisa membuka dari tablet mana pun di outlet).
  createRoute({
    getParentRoute: () => root,
    path: '/pos/staff',
    component: () => (
      <RequireSession>
        <StaffPinPage />
      </RequireSession>
    ),
  }),
  createRoute({
    getParentRoute: () => root,
    path: '/pos/shift/open',
    component: () => (
      <RequireSession>
        <OpenShiftPage />
      </RequireSession>
    ),
  }),
  createRoute({
    getParentRoute: () => root,
    path: '/pos',
    component: () => (
      <RequireSession>
        <RequireShift>
          <CashierPage />
        </RequireShift>
      </RequireSession>
    ),
  }),
];

export const createAppRouter = (queryClient: QueryClient, history?: RouterHistory) =>
  createRouter({ routeTree: root.addChildren(routes), context: { queryClient }, history });

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
