import { setupServer } from 'msw/node';

import { backofficeHandlers } from './backoffice';
import { catalogCsvHandlers } from './catalog-csv';
import { handlers } from './handlers';
import { outletSettingsHandlers } from './outlet-settings';
import { posHandlers } from './pos';
import { staffHandlers } from './staff';
import { streamHandlers } from './stream';

/** Server tiruan untuk Vitest (jsdom). */
export const mockServer = setupServer(
  ...backofficeHandlers,
  ...catalogCsvHandlers,
  ...outletSettingsHandlers,
  ...staffHandlers,
  ...handlers,
  ...posHandlers,
  ...streamHandlers,
);
