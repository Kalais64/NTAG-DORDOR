// @vitest-environment jsdom
// Klien stream terhadap server tiruan MSW (fetch + ReadableStream nyata, jam nyata, refresh PLATFORM-005 nyata).
import {
  OpenShiftRequestSchema,
  PinLoginResponseSchema,
  ShiftSchema,
  type SseMessage,
} from '@seduhin/contracts';
import { E1_DEVICE_TOKENS, E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { expireMockSessions } from '../../../mocks/handlers';
import { mockServer } from '../../../mocks/node';
import { dropMockStreams } from '../../../mocks/stream';
import { loginAs } from '../../../test/harness';
import { api, bearerAuth, type Auth } from '../api';
import { session } from '../session';
import { uuidv7 } from '../uuidv7';
import { forgetCursors, openOutletStream } from './outlet-stream';

const OUTLET = E1_IDS.outlet.A_SNP;

function requests() {
  const urls: string[] = [];
  mockServer.events.on('request:start', ({ request }) => {
    const u = new URL(request.url);
    urls.push(u.pathname + u.search);
  });
  return urls;
}

const openShift = (auth: Auth) =>
  api('/shifts/open', {
    method: 'POST',
    auth,
    body: OpenShiftRequestSchema.encode({ id: uuidv7() }),
    schema: ShiftSchema,
  });

afterEach(() => {
  mockServer.events.removeAllListeners();
  forgetCursors();
});

describe('stream SSE lewat MSW [PLATFORM-008]', () => {
  it('ShiftOpened tiba realtime; server putus + token habis → refresh, sambung ulang ?since= tanpa event terlewat', async () => {
    await loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
    const sid = session.id();
    const urls = requests();
    const events: SseMessage[] = [];
    const status: boolean[] = [];
    const stream = openOutletStream({
      outletId: OUTLET,
      onEvent: (m) => events.push(m),
      onReset: () => undefined,
      onStatus: (s) => status.push(s),
      random: () => 0,
    });
    await vi.waitFor(() => {
      expect(status.at(-1)).toBe(true);
    });
    const first = await openShift(bearerAuth());
    await vi.waitFor(() => {
      expect(events.map((e) => e.ref)).toEqual([{ shiftId: first.id }]);
    });

    // Server mati 700 ms; selama putus kasir K2 di outlet yang sama membuka shift; lalu access token habis.
    dropMockStreams(700);
    const k2 = await api('/auth/pin', {
      method: 'POST',
      auth: { device: E1_DEVICE_TOKENS.A_SNP_K2 },
      body: { userId: E1_IDS.user.Sari, pin: '111111' },
      schema: PinLoginResponseSchema,
    });
    const second = await openShift({ bearer: k2.accessToken });
    expireMockSessions();
    await vi.waitFor(
      () => {
        expect(events.map((e) => e.ref)).toEqual([{ shiftId: first.id }, { shiftId: second.id }]);
      },
      { timeout: 5_000 },
    );
    const streams = urls.filter((u) => u.includes('/stream'));
    expect(streams.length).toBeGreaterThanOrEqual(3);
    expect(streams[0]).toMatch(/\/stream$/);
    expect(streams.slice(1).every((u) => u.endsWith(`?since=${String(events[0]?.seq)}`))).toBe(
      true,
    );
    expect(urls.filter((u) => u === '/api/auth/refresh')).toHaveLength(1);
    expect(session.id()).toBe(sid);
    stream.stop();
  });
});
