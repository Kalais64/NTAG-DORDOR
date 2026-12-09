// @vitest-environment jsdom
import { BackofficeMeResponseSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  expireMockBoAccess,
  expireMockBoRefresh,
  issueMockBoSession,
} from '../../../mocks/backoffice';
import { mockServer } from '../../../mocks/node';
import '../../../test/harness';
import { ApiFailure } from '../../lib/api';
import { boDb, boGet, endBoSession, startBoSession } from './bo-session';

const me = () => boGet('/bo/me', BackofficeMeResponseSchema);
const stored = async () => (await boDb.refresh.get('self'))?.refreshToken;

/** Permintaan ke `/api/auth/*` yang dikirim klien: path + header Authorization (harus kosong untuk backoffice). */
let calls: { path: string; auth: string | null }[] = [];
const record = ({ request }: { request: Request }) => {
  const path = new URL(request.url).pathname;
  if (path.startsWith('/api/auth/'))
    calls.push({ path, auth: request.headers.get('Authorization') });
};
beforeEach(() => {
  calls = [];
  mockServer.events.on('request:start', record);
});
afterEach(() => {
  mockServer.events.removeListener('request:start', record);
});

describe('sesi backoffice [CORE_IAM-005]', () => {
  it('access di memori, refresh token di IndexedDB; /bo/me berbearer', async () => {
    const s = issueMockBoSession('rina@kota.id', 'A');
    await startBoSession(s);
    expect(await stored()).toBe(s.refreshToken);
    const res = await me();
    expect(res.tenant.id).toBe(E1_IDS.tenant.A);
    expect(res.outlets.map((o) => o.code)).toEqual(['SNP', 'KMG']);
    expect(calls).toEqual([]);
  });

  it('access habis: 401 paralel → satu refresh (tanpa Authorization), keduanya berhasil', async () => {
    const s = issueMockBoSession('andi@kota.id', 'B');
    await startBoSession(s);
    expireMockBoAccess();
    const [a, b] = await Promise.all([me(), me()]);
    expect([a.tenant.id, b.tenant.id]).toEqual([E1_IDS.tenant.B, E1_IDS.tenant.B]);
    expect(calls).toEqual([{ path: '/api/auth/refresh', auth: null }]);
    expect(await stored()).not.toBe(s.refreshToken);
  });

  it('refresh ditolak (401) → refresh token dibuang, galat 401', async () => {
    await startBoSession(issueMockBoSession('rina@kota.id', 'A'));
    expireMockBoAccess();
    expireMockBoRefresh();
    const e: unknown = await me().catch((x: unknown) => x);
    expect(e instanceof ApiFailure && e.status).toBe(401);
    expect(await stored()).toBeUndefined();
    // Tanpa sesi: tidak ada refresh lagi, langsung 401.
    calls = [];
    expect(await me().catch((x: unknown) => x)).toBeInstanceOf(ApiFailure);
    expect(calls).toEqual([]);
  });

  it('muat ulang (access tidak di memori) → refresh dari IndexedDB dulu', async () => {
    const s = issueMockBoSession('rina@kota.id', 'A');
    await boDb.refresh.put({ id: 'self', ...s });
    expect((await me()).user.displayName).toBe('Rina');
    expect(calls).toEqual([{ path: '/api/auth/refresh', auth: null }]);
  });

  it('Keluar → logout tanpa Authorization, refresh token tidak bisa dipakai lagi', async () => {
    const s = issueMockBoSession('rina@kota.id', 'A');
    await startBoSession(s);
    await endBoSession();
    expect(calls).toEqual([{ path: '/api/auth/logout', auth: null }]);
    expect(await stored()).toBeUndefined();
    await boDb.refresh.put({ id: 'self', ...s });
    expect(await me().catch((x: unknown) => x)).toBeInstanceOf(ApiFailure);
  });
});
