import { setupWorker } from 'msw/browser';

import { backofficeHandlers } from './backoffice';
import { catalogCsvHandlers } from './catalog-csv';
import {
  disableMockUser,
  expireMockRefresh,
  expireMockSessions,
  handlers,
  setMockPinStatus,
  throttleMockDevice,
} from './handlers';
import { bumpMockTaxSettings, outletSettingsHandlers } from './outlet-settings';
import { posHandlers, setMockTaxSettings, setMockVariantPrice } from './pos';
import { staffHandlers } from './staff';
import { dropMockStreams, streamHandlers } from './stream';

/** Kendali server tiruan untuk smoke Playwright (`page.evaluate`); hanya ada di mode MSW. */
export interface MockControl {
  disableUser: typeof disableMockUser;
  expireSessions: typeof expireMockSessions;
  expireRefresh: typeof expireMockRefresh;
  dropStreams: typeof dropMockStreams;
  bumpTaxSettings: typeof bumpMockTaxSettings;
  setTaxSettings: typeof setMockTaxSettings;
  setVariantPrice: typeof setMockVariantPrice;
  setPinStatus: typeof setMockPinStatus;
  throttleDevice: typeof throttleMockDevice;
}

/** Server tiruan di browser (dev). Worker disajikan plugin `msw/vite` mode worker-only. */
export async function startMockWorker() {
  const control: MockControl = {
    disableUser: disableMockUser,
    expireSessions: expireMockSessions,
    expireRefresh: expireMockRefresh,
    dropStreams: dropMockStreams,
    bumpTaxSettings: bumpMockTaxSettings,
    setTaxSettings: setMockTaxSettings,
    setVariantPrice: setMockVariantPrice,
    setPinStatus: setMockPinStatus,
    throttleDevice: throttleMockDevice,
  };
  Object.assign(window, { __seduhinMock: control });
  const all = [
    ...backofficeHandlers,
    ...catalogCsvHandlers,
    ...outletSettingsHandlers,
    ...staffHandlers,
    ...handlers,
    ...posHandlers,
    ...streamHandlers,
  ];
  await setupWorker(...all).start({ onUnhandledFrame: 'bypass', quiet: true });
}
