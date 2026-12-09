// Harness Vitest (jsdom): IndexedDB palsu, MSW node, render app lengkap dengan router memori.
import 'fake-indexeddb/auto';

import { PinLoginResponseSchema } from '@seduhin/contracts';
import { E1_DEVICE_TOKENS } from '@seduhin/contracts/fixtures/e1';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { cleanup, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';

import { resetMockState } from '../mocks/handlers';
import { mockServer } from '../mocks/node';
import { startSession } from '../src/features/auth/pin-session';
import { endBoSession } from '../src/features/backoffice-auth/bo-session';
import { cartStore } from '../src/features/order/cart-store';
import { api } from '../src/lib/api';
import { db, saveDeviceToken } from '../src/lib/device';
import { session } from '../src/lib/session';
import { createAppRouter } from '../src/router';

beforeAll(() => {
  // jsdom tidak punya scrollTo (dipakai pemulihan scroll router).
  window.scrollTo = () => undefined;
  mockServer.listen({ onUnhandledFrame: 'error' });
});
afterEach(async () => {
  cleanup();
  await endBoSession();
  mockServer.resetHandlers();
  resetMockState();
  session.clear();
  await Promise.all([db.device.clear(), db.cart.clear()]);
  await cartStore.load();
});
afterAll(() => {
  mockServer.close();
});

/** Pasang perangkat contoh lalu login PIN lewat API tiruan (tanpa UI). */
export async function loginAs(device: keyof typeof E1_DEVICE_TOKENS, userId: string, pin: string) {
  const row = await saveDeviceToken(E1_DEVICE_TOKENS[device]);
  const res = await api('/auth/pin', {
    method: 'POST',
    auth: { device: row.token },
    body: { userId, pin },
    schema: PinLoginResponseSchema,
  });
  await startSession(res);
}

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
