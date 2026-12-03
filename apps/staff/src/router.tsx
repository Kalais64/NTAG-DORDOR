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

import { Shell } from './components/shell';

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
  createRoute({
    getParentRoute: () => root,
    path: '/pos',
    component: () => (
      <Shell title="Kasir">
        <p className="p-8 text-center">Layar kasir menyusul (CORE_POS-003).</p>
      </Shell>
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
