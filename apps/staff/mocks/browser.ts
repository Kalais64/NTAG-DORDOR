import { setupWorker } from 'msw/browser';

import { handlers } from './handlers';

/** Server tiruan di browser (dev). Worker disajikan plugin `msw/vite` mode worker-only. */
export async function startMockWorker() {
  await setupWorker(...handlers).start({ onUnhandledFrame: 'bypass', quiet: true });
}
