import { setupServer } from 'msw/node';

import { handlers } from './handlers';
import { posHandlers } from './pos';
import { streamHandlers } from './stream';

/** Server tiruan untuk Vitest (jsdom). */
export const mockServer = setupServer(...handlers, ...posHandlers, ...streamHandlers);
