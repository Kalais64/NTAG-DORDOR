import { setupWorker } from 'msw/browser';

import { backofficeHandlers } from './backoffice';
import {
  disableMockUser,
  expireMockRefresh,
  expireMockSessions,
  handlers,
  setMockPinStatus,
  throttleMockDevice,
} from './handlers';
import {
  bumpMockTaxSettings,
  outletSettingsHandlers,
  setMockDayCutoffRecentlyChanged,
  setMockOutletStatus,
} from './outlet-settings';
import { posHandlers } from './pos';
import { staffHandlers } from './staff';
import { dropMockStreams, streamHandlers } from './stream';

/** Kendali server tiruan untuk smoke Playwright (`page.evaluate`); hanya ada di mode MSW. */
export interface MockControl {
  disableUser: typeof disableMockUser;
  expireSessions: typeof expireMockSessions;
  expireRefresh: typeof expireMockRefresh;
  dropStreams: typeof dropMockStreams;
  bumpTaxSettings: typeof bumpMockTaxSettings;
  setOutletStatus: typeof setMockOutletStatus;
  setDayCutoffRecentlyChanged: typeof setMockDayCutoffRecentlyChanged;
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
    setOutletStatus: setMockOutletStatus,
    setDayCutoffRecentlyChanged: setMockDayCutoffRecentlyChanged,
    setPinStatus: setMockPinStatus,
    throttleDevice: throttleMockDevice,
  };
  Object.assign(window, { __seduhinMock: control });
  const all = [
    ...backofficeHandlers,
    ...outletSettingsHandlers,
    ...staffHandlers,
    ...handlers,
    ...posHandlers,
    ...streamHandlers,
  ];
  await setupWorker(...all).start({ onUnhandledFrame: 'bypass', quiet: true });
}
