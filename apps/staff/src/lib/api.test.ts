// @vitest-environment jsdom
import { StaffListResponseSchema } from '@seduhin/contracts';
import { E1_DEVICE_TOKENS, E1_STAFF } from '@seduhin/contracts/fixtures/e1';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { mockServer } from '../../mocks/node';
import '../../test/harness';
import { api, ApiFailure, apiBaseUrl, NetworkFailure, ResponseMismatch } from './api';
import { commonErrorText } from './error-text';
import { session } from './session';

const device = { device: E1_DEVICE_TOKENS.A_SNP_K1 };
const Ok = z.object({ ok: z.boolean() });

/** Rekam URL + Authorization lalu jawab `reply`. */
function capture(reply: () => Response, url = '/api/ping') {
  const seen: { url: string; auth: string | null }[] = [];
  mockServer.use(
    http.all(url, ({ request }) => {
      seen.push({ url: request.url, auth: request.headers.get('Authorization') });
      return reply();
    }),
  );
  return seen;
}

describe('klien API [CORE_POS-003]', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('base URL: MSW = origin halaman; VITE_API_MOCK=0 = VITE_API_BASE_URL (dev :3000, produksi origin)', () => {
    const origin = window.location.origin;
    expect(apiBaseUrl({ DEV: true })).toBe(origin);
    expect(apiBaseUrl({ DEV: true, VITE_API_MOCK: '0' })).toBe('http://localhost:3000');
    // Produksi tanpa VITE_API_BASE_URL → origin halaman (`/api` relatif), bukan localhost.
    expect(apiBaseUrl({ DEV: false })).toBe(origin);
    expect(apiBaseUrl({ DEV: false, VITE_API_BASE_URL: 'https://api.kafe.id' })).toBe(
      'https://api.kafe.id',
    );
    expect(
      apiBaseUrl({ DEV: true, VITE_API_MOCK: '0', VITE_API_BASE_URL: 'http://10.0.0.5:3000/' }),
    ).toBe('http://10.0.0.5:3000');
    // Kosong = origin halaman (proxy `/api` Vite untuk tablet di LAN).
    expect(apiBaseUrl({ DEV: true, VITE_API_MOCK: '0', VITE_API_BASE_URL: '' })).toBe(origin);
  });

  it('mode API nyata memanggil <base>/api/<path> dengan skema Device / Bearer', async () => {
    vi.stubEnv('VITE_API_MOCK', '0');
    vi.stubEnv('VITE_API_BASE_URL', 'http://api.test');
    const seen = capture(() => HttpResponse.json({ ok: true }), 'http://api.test/api/ping');
    await api('/ping', { auth: device, schema: Ok });
    await api('/ping', { auth: { bearer: 'abc' }, schema: Ok });
    expect(seen).toEqual([
      { url: 'http://api.test/api/ping', auth: `Device ${E1_DEVICE_TOKENS.A_SNP_K1}` },
      { url: 'http://api.test/api/ping', auth: 'Bearer abc' },
    ]);
  });

  it('tolerant reader: field baru diabaikan; field wajib hilang = ResponseMismatch', async () => {
    capture(() =>
      HttpResponse.json({
        ...E1_STAFF.A_SNP,
        extra: 1,
        outlet: { ...E1_STAFF.A_SNP.outlet, x: 2 },
      }),
    );
    const res = await api('/ping', { auth: device, schema: StaffListResponseSchema });
    expect(res.outlet).toEqual({ code: 'SNP', name: 'Senopati', timezone: 'Asia/Jakarta' });
    expect(res).not.toHaveProperty('extra');

    mockServer.use(http.get('/api/ping', () => HttpResponse.json({ staff: [] })));
    const e = await api('/ping', { auth: device, schema: StaffListResponseSchema }).catch(
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(ResponseMismatch);
    expect(commonErrorText(e)).toBe(
      'Versi aplikasi tidak cocok dengan server. Muat ulang aplikasi.',
    );
  });

  it('galat kontrak terbaca beserta details (Rupiah → bigint)', async () => {
    capture(() =>
      HttpResponse.json(
        { code: 'INSUFFICIENT_TENDER', message: 'x', details: { payable: 80500 } },
        { status: 422 },
      ),
    );
    const e = await api('/ping', { auth: device, schema: Ok }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiFailure);
    expect((e as ApiFailure).error).toEqual({
      code: 'INSUFFICIENT_TENDER',
      message: 'x',
      details: { payable: 80500n },
    });
  });

  it('badan galat di luar kontrak (502 HTML, kode baru) → ApiFailure tanpa error, pesan umum', async () => {
    capture(() => new HttpResponse('<html>Bad Gateway</html>', { status: 502 }));
    const e502 = await api('/ping', { auth: device, schema: Ok }).catch((x: unknown) => x);
    expect(e502).toBeInstanceOf(ApiFailure);
    expect((e502 as ApiFailure).error).toBeNull();
    expect(commonErrorText(e502)).toBe('Server sedang bermasalah. Tunggu sebentar lalu coba lagi.');

    mockServer.use(
      http.get('/api/ping', () =>
        HttpResponse.json({ code: 'RATE_LIMITED', message: 'x' }, { status: 429 }),
      ),
    );
    const e429 = await api('/ping', { auth: device, schema: Ok }).catch((x: unknown) => x);
    expect((e429 as ApiFailure).status).toBe(429);
    expect(commonErrorText(e429)).toBe('Permintaan ditolak server. Coba lagi.');
  });

  it('jaringan putus dan timeout → NetworkFailure', async () => {
    capture(() => HttpResponse.error());
    await expect(api('/ping', { auth: device, schema: Ok })).rejects.toBeInstanceOf(NetworkFailure);

    mockServer.use(
      http.get('/api/ping', async () => {
        await delay('infinite');
        return HttpResponse.json({ ok: true });
      }),
    );
    await expect(api('/ping', { auth: device, schema: Ok, timeoutMs: 30 })).rejects.toBeInstanceOf(
      NetworkFailure,
    );
  });

  it('401 pada Bearer mengosongkan sesi PIN; 401 pada token perangkat tidak', async () => {
    const user = { id: 'u', displayName: 'Sari', roleCode: 'kasir', permissions: [] };
    session.set({ accessToken: 't', expiresAt: Date.now() + 900_000, user });
    capture(() => HttpResponse.json({ code: 'DEVICE_INVALID', message: 'x' }, { status: 401 }));
    await expect(api('/ping', { auth: device, schema: Ok })).rejects.toBeInstanceOf(ApiFailure);
    expect(session.get()).not.toBeNull();

    mockServer.use(
      http.get('/api/ping', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'x' }, { status: 401 }),
      ),
    );
    await expect(api('/ping', { auth: { bearer: 't' }, schema: Ok })).rejects.toBeInstanceOf(
      ApiFailure,
    );
    expect(session.get()).toBeNull();
  });
});
