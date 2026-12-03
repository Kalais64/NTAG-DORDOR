import type { QueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  redirect,
  type RouterHistory,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { Shell } from './components/shell';
import { DevicePage } from './features/auth/device-page';
import { LoginPage } from './features/auth/login-page';
import { useSession } from './lib/session';

/** Halaman yang butuh login PIN. 401 di mana pun mengosongkan sesi → kembali ke layar PIN. */
function RequireSession({ children }: { children: ReactNode }) {
  return useSession() ? children : <Navigate to="/pos/login" />;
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
  createRoute({ getParentRoute: () => root, path: '/pos/dev-device', component: DevicePage }),
  createRoute({ getParentRoute: () => root, path: '/pos/login', component: LoginPage }),
  createRoute({
    getParentRoute: () => root,
    path: '/pos',
    component: () => (
      <RequireSession>
        <Shell title="Kasir">
          <p className="p-8 text-center">Layar kasir menyusul (CORE_POS-003).</p>
        </Shell>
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
