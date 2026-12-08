import { setupWorker } from 'msw/browser';

import { disableMockUser, expireMockRefresh, expireMockSessions, handlers } from './handlers';
import { posHandlers } from './pos';

/** Kendali server tiruan untuk smoke Playwright (`page.evaluate`); hanya ada di mode MSW. */
export interface MockControl {
  disableUser: typeof disableMockUser;
  expireSessions: typeof expireMockSessions;
  expireRefresh: typeof expireMockRefresh;
}

/** Server tiruan di browser (dev). Worker disajikan plugin `msw/vite` mode worker-only. */
export async function startMockWorker() {
  const control: MockControl = {
    disableUser: disableMockUser,
    expireSessions: expireMockSessions,
    expireRefresh: expireMockRefresh,
  };
  Object.assign(window, { __seduhinMock: control });
  await setupWorker(...handlers, ...posHandlers).start({ onUnhandledFrame: 'bypass', quiet: true });
}
