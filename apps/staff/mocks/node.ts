import { setupServer } from 'msw/node';

import { backofficeHandlers } from './backoffice';
import { handlers } from './handlers';
import { outletSettingsHandlers } from './outlet-settings';
import { posHandlers } from './pos';
import { streamHandlers } from './stream';

/** Server tiruan untuk Vitest (jsdom). */
export const mockServer = setupServer(
  ...backofficeHandlers,
  ...outletSettingsHandlers,
  ...handlers,
  ...posHandlers,
  ...streamHandlers,
);
