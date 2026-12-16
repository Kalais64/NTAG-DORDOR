import {
  BackofficeSessionSchema,
  LogoutRequestSchema,
  RefreshRequestSchema,
  type BackofficeSession,
} from '@seduhin/contracts';
import Dexie, { type EntityTable } from 'dexie';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';

import { api, ApiFailure, REFRESH_EARLY_MS } from '../../lib/api';
import { accessExpiry } from '../../lib/session';

/**
 * Sesi backoffice (CORE_IAM-005): access token 15 mnt di memori, refresh token (JWT, berhari-hari) di IndexedDB
 * terpisah dari perangkat POS — HP Owner tidak punya token perangkat. Muat ulang halaman → refresh dulu.
 */
interface RefreshRow {
  id: 'self';
  refreshToken: string;
  refreshExpiresAt: string;
}
export const boDb = new Dexie('seduhin-backoffice') as Dexie & {
  refresh: EntityTable<RefreshRow, 'id'>;
};
boDb.version(1).stores({ refresh: 'id' });

interface Access {
  token: string;
  expiresAt: number;
}
let access: Access | null = null;
/** Naik di setiap login/keluar: refresh milik sesi lama tidak pernah menyentuh sesi baru. */
let gen = 0;
const listeners = new Set<() => void>();
const setAccess = (next: Access | null) => {
  access = next;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
/** Access token backoffice di memori (null = belum login, sudah keluar, atau ditolak server). */
export const useBoAccess = () => useSyncExternalStore(subscribe, () => access);

const saveRefresh = (s: BackofficeSession) =>
  boDb.refresh.put({
    id: 'self',
    refreshToken: s.refreshToken,
    refreshExpiresAt: s.refreshExpiresAt,
  });

export async function startBoSession(s: BackofficeSession) {
  gen += 1;
  await saveRefresh(s);
  setAccess({ token: s.accessToken, expiresAt: accessExpiry(s.expiresIn) });
}

/** Keluar: layar login langsung tampil, lalu `POST /auth/logout` mencabut family di server (gagal = diabaikan). */
export async function endBoSession() {
  gen += 1;
  const row = await boDb.refresh.get('self');
  await boDb.refresh.delete('self');
  setAccess(null);
  if (!row) return;
  await api('/auth/logout', {
    method: 'POST',
    auth: { anonymous: true },
    body: LogoutRequestSchema.encode({ refreshToken: row.refreshToken }),
    schema: z.null(),
  }).catch(() => undefined);
}

const is401 = (e: unknown): e is ApiFailure => e instanceof ApiFailure && e.status === 401;
/** 401 `LOGIN_FAILED` (ganti sandi sukarela salah) bukan sesi habis — jangan refresh/logout. */
const isSession401 = (e: unknown) => is401(e) && e.error?.code !== 'LOGIN_FAILED';
/** Server menolak sesi (401): refresh token dibuang agar guard tidak mencoba lagi → layar login. */
async function reject() {
  await boDb.refresh.delete('self');
  setAccess(null);
}
let inflight: Promise<string | null> | null = null;

/**
 * Access token baru dari refresh token tersimpan (single-flight; `stale` sudah diganti → token sekarang). `null` =
 * tidak ada sesi atau refresh ditolak (401 → sesi dibuang, kembali ke login). Offline/5xx dilempar, sesi tetap.
 */
export function refreshBo(stale?: string): Promise<string | null> {
  if (stale !== undefined && access && access.token !== stale) return Promise.resolve(access.token);
  inflight ??= rotate().finally(() => {
    inflight = null;
  });
  return inflight;
}

async function rotate(): Promise<string | null> {
  const g = gen;
  const row = await boDb.refresh.get('self');
  if (!row || Date.parse(row.refreshExpiresAt) <= Date.now()) {
    if (g === gen) setAccess(null);
    return null;
  }
  try {
    const res = await api('/auth/refresh', {
      method: 'POST',
      auth: { anonymous: true },
      body: RefreshRequestSchema.encode({ refreshToken: row.refreshToken }),
      schema: BackofficeSessionSchema,
    });
    if (g !== gen) return null;
    await saveRefresh(res);
    setAccess({ token: res.accessToken, expiresAt: accessExpiry(res.expiresIn) });
    return res.accessToken;
  } catch (e) {
    if (!is401(e) || g !== gen) throw e;
    await reject();
    return null;
  }
}

/** GET berbearer backoffice: token hampir habis → refresh dulu; 401 → refresh sekali lalu kirim ulang sekali. */
export const boGet = <S extends z.ZodType>(path: string, schema: S) => boApi(path, schema);

/** Body sudah dalam bentuk JSON wire (hasil `Schema.encode`). */
export interface BoWrite {
  method: 'POST' | 'PUT' | 'PATCH';
  body: unknown;
}

/** Jalankan request berbearer backoffice: refresh proaktif sebelum habis, 401 → refresh sekali lalu ulang sekali. */
export async function withBoToken<T>(run: (token: string) => Promise<T>): Promise<T> {
  let token = access?.token ?? (await refreshBo());
  if (access && access.expiresAt - Date.now() < REFRESH_EARLY_MS)
    token = (await refreshBo(access.token).catch(() => null)) ?? token;
  if (token === null) throw new ApiFailure(401, null, 'UNAUTHENTICATED');
  try {
    return await run(token);
  } catch (e) {
    if (!isSession401(e)) throw e;
    const next = await refreshBo(token);
    if (next === null) throw e;
    try {
      return await run(next);
    } catch (again) {
      if (isSession401(again) && access?.token === next) await reject();
      throw again;
    }
  }
}

/** Request berbearer backoffice (GET atau tulis); aturan refresh sama dengan `boGet`. */
export const boApi = <S extends z.ZodType>(
  path: string,
  schema: S,
  write?: BoWrite,
): Promise<z.output<S>> =>
  withBoToken((token) => api(path, { ...write, auth: { bearer: token }, schema }));
