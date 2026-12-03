// Harness Vitest (jsdom): IndexedDB palsu, MSW node, render app lengkap dengan router memori.
import 'fake-indexeddb/auto';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { cleanup, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';

import { resetMockState } from '../mocks/handlers';
import { mockServer } from '../mocks/node';
import { db } from '../src/lib/device';
import { session } from '../src/lib/session';
import { createAppRouter } from '../src/router';

beforeAll(() => {
  // jsdom tidak punya scrollTo (dipakai pemulihan scroll router).
  window.scrollTo = () => undefined;
  mockServer.listen({ onUnhandledFrame: 'error' });
});
afterEach(async () => {
  cleanup();
  mockServer.resetHandlers();
  resetMockState();
  session.clear();
  await Promise.all([db.device.clear(), db.cart.clear()]);
});
afterAll(() => {
  mockServer.close();
});

export function renderApp(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
