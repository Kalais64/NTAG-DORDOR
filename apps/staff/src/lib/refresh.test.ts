// @vitest-environment jsdom
import { CurrentShiftResponseSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  expireMockRefresh,
  expireMockSessions,
  mockRefreshStatus,
  REFRESH_GRACE_MS,
} from '../../mocks/handlers';
import { mockServer } from '../../mocks/node';
import { loginAs } from '../../test/harness';
import { lockSession } from '../features/auth/pin-session';
import { api, ApiFailure, bearerAuth, NetworkFailure } from './api';
import { getDevice, saveRefreshToken } from './device';
import { session } from './session';

const sari = () => loginAs('A_SNP_K1', E1_IDS.user.Sari, '111111');
const current = (auth = bearerAuth()) =>
  api('/shifts/current', { auth, schema: CurrentShiftResponseSchema });
const storedRefresh = async () => (await getDevice())?.refreshToken;

interface Call {
  path: string;
  auth: string | null;
  refreshToken?: string;
}

/** Catat setiap request: path + body refresh/logout + Authorization. */
function record() {
  const calls: Call[] = [];
  mockServer.events.on('request:start', ({ request }) => {
    const path = new URL(request.url).pathname;
    const entry = { path, auth: request.headers.get('Authorization') };
    calls.push(entry);
    if (path.startsWith('/api/auth/') && request.method === 'POST')
      void request
        .clone()
        .json()
        .then((b: { refreshToken?: string }) => Object.assign(entry, b));
  });
  return calls;
}
const paths = (calls: Call[], p: string) => calls.filter((c) => c.path === p);

afterEach(() => {
  mockServer.events.removeAllListeners();
  vi.restoreAllMocks();
});

describe('refresh token sesi PIN [PLATFORM-005]', () => {
  it('401 bersamaan → satu refresh (single-flight), semua request diulang sekali dan berhasil', async () => {
    await sari();
    const r1 = await storedRefresh();
    const calls = record();
    expireMockSessions();

    const results = await Promise.all([current(), current(), current()]);
    expect(results.every((r) => r.shift === null)).toBe(true);
    expect(paths(calls, '/api/auth/refresh')).toHaveLength(1);
    expect(paths(calls, '/api/shifts/current')).toHaveLength(6);
    expect(session.get()?.user.displayName).toBe('Sari');
    const r2 = await storedRefresh();
    expect(r2).not.toBe(r1);
    expect(r1 && mockRefreshStatus(r1)).toBe('rotated');
  });

  it('rotasi: refresh berikutnya memakai token baru, bukan token lama (tidak memicu deteksi pakai ulang)', async () => {
    await sari();
    const r1 = await storedRefresh();
    const calls = record();
    expireMockSessions();
    await current();
    const r2 = await storedRefresh();
    expireMockSessions();
    await current();

    const sent = paths(calls, '/api/auth/refresh').map((c) => c.refreshToken);
    expect(sent).toEqual([r1, r2]);
    expect(r2 && mockRefreshStatus(r2)).toBe('rotated');
    expect(session.get()).not.toBeNull();
  });

  it('pakai ulang token lama di luar masa tenggang → server mencabut family, sesi berakhir, keranjang tak disentuh', async () => {
    await sari();
    const r1 = (await storedRefresh()) ?? '';
    const dev = await getDevice();
    expireMockSessions();
    await current();
    const r2 = (await storedRefresh()) ?? '';

    // Salinan token lama (mis. dicuri) dipakai 31 dtk kemudian.
    await saveRefreshToken(r1, dev?.refreshExpiresAt ?? '');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + REFRESH_GRACE_MS + 1_000);
    expireMockSessions();
    await expect(current()).rejects.toBeInstanceOf(ApiFailure);

    expect(session.get()).toBeNull();
    expect(session.ended()).toBe('rejected');
    expect(mockRefreshStatus(r2)).toBe('revoked');
    expect(await storedRefresh()).toBeUndefined();
  });

  it('refresh ditolak → sesi berakhir (rejected), request asli tidak dikirim ulang', async () => {
    await sari();
    const calls = record();
    expireMockSessions();
    expireMockRefresh();

    await expect(current()).rejects.toMatchObject({ status: 401 });
    expect(session.get()).toBeNull();
    expect(session.ended()).toBe('rejected');
    expect(paths(calls, '/api/shifts/current')).toHaveLength(1);
    expect(paths(calls, '/api/auth/refresh')).toHaveLength(1);
  });

  it('refresh offline → NetworkFailure, sesi dan refresh token tetap', async () => {
    await sari();
    const r1 = await storedRefresh();
    expireMockSessions();
    mockServer.use(http.post('/api/auth/refresh', () => HttpResponse.error()));

    await expect(current()).rejects.toBeInstanceOf(NetworkFailure);
    expect(session.get()?.user.displayName).toBe('Sari');
    expect(await storedRefresh()).toBe(r1);
  });

  it('proaktif: access token sisa <1 mnt → refresh dulu, request dikirim sekali dengan token baru', async () => {
    await sari();
    const s = session.get();
    if (!s) throw new Error('belum login');
    session.renew(session.id(), s.accessToken, Date.now() + 30_000);
    const calls = record();

    await current();
    expect(calls.map((c) => c.path)).toEqual(['/api/auth/refresh', '/api/shifts/current']);
    expect(session.get()?.expiresAt).toBeGreaterThan(Date.now() + 14 * 60_000);
  });

  it('401 lambat milik sesi lama (Sari) tidak mengakhiri sesi baru (Rina) dan tidak memicu refresh', async () => {
    await sari();
    const sariAuth = bearerAuth();
    await lockSession();
    await loginAs('A_SNP_K1', E1_IDS.user.Rina, '900001');
    const calls = record();
    mockServer.use(
      http.get('/api/shifts/current', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'x' }, { status: 401 }),
      ),
    );

    await expect(current(sariAuth)).rejects.toMatchObject({ status: 401 });
    expect(session.get()?.user.displayName).toBe('Rina');
    expect(paths(calls, '/api/auth/refresh')).toHaveLength(0);
  });

  it('Kunci → layar PIN langsung, POST /auth/logout mencabut family, refresh token dibuang dari perangkat', async () => {
    await sari();
    const r1 = (await storedRefresh()) ?? '';
    const calls = record();

    await lockSession();
    expect(session.ended()).toBe('locked');
    expect(paths(calls, '/api/auth/logout')).toHaveLength(1);
    expect(paths(calls, '/api/auth/logout')[0]?.auth).toMatch(/^Device /);
    expect(mockRefreshStatus(r1)).toBe('revoked');
    expect(await storedRefresh()).toBeUndefined();
  });
});
