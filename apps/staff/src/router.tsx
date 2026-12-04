import type { QueryClient } from '@tanstack/react-query';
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
import type { ReactNode } from 'react';

import { LoginPage } from './features/auth/login-page';
import { CashierPage } from './features/order/cashier-page';
import { OpenShiftPage } from './features/shift/open-shift-page';
import { useCurrentShift } from './features/shift/use-current-shift';
import { useSession } from './lib/session';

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

const root = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Outlet,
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
