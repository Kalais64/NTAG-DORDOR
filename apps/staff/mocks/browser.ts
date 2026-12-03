import { setupWorker } from 'msw/browser';

import { handlers } from './handlers';
import { posHandlers } from './pos';

/** Server tiruan di browser (dev). Worker disajikan plugin `msw/vite` mode worker-only. */
export async function startMockWorker() {
  await setupWorker(...handlers, ...posHandlers).start({ onUnhandledFrame: 'bypass', quiet: true });
}
