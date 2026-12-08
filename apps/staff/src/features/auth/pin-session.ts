import { LogoutRequestSchema, type PinLoginResponse } from '@seduhin/contracts';
import { z } from 'zod';

import { api } from '../../lib/api';
import { clearRefreshToken, getDevice, saveRefreshToken } from '../../lib/device';
import { accessExpiry, session } from '../../lib/session';

/** Login PIN berhasil: refresh token ke IndexedDB (bersama token perangkat), access token ke memori. */
export async function startSession(res: PinLoginResponse) {
  await saveRefreshToken(res.refreshToken, res.refreshExpiresAt);
  session.set({
    accessToken: res.accessToken,
    expiresAt: accessExpiry(res.expiresIn),
    user: res.user,
  });
}

/**
 * Tombol Kunci: layar PIN langsung tampil, lalu `POST /auth/logout` mencabut family refresh token di server.
 * Gagal kirim (offline) tidak menahan kasir; token yang tertinggal di server habis sendiri (idle 4 jam).
 */
export async function lockSession() {
  session.clear('locked');
  const dev = await getDevice();
  const refreshToken = dev?.refreshToken;
  if (!dev || !refreshToken) return;
  await clearRefreshToken();
  await api('/auth/logout', {
    method: 'POST',
    auth: { device: dev.token },
    body: LogoutRequestSchema.encode({ refreshToken }),
    schema: z.null(),
  }).catch(() => undefined);
}
