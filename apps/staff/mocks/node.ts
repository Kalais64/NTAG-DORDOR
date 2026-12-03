import { setupServer } from 'msw/node';

import { handlers } from './handlers';

/** Server tiruan untuk Vitest (jsdom). */
export const mockServer = setupServer(...handlers);
