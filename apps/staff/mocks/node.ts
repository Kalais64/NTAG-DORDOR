import { setupServer } from 'msw/node';

import { handlers } from './handlers';
import { posHandlers } from './pos';

/** Server tiruan untuk Vitest (jsdom). */
export const mockServer = setupServer(...handlers, ...posHandlers);
