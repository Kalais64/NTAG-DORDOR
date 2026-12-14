import {
  API_PREFIX,
  ApiErrorSchema,
  AUTH_SCHEME,
  RefreshRequestSchema,
  RefreshResponseSchema,
  type ApiError,
} from '@seduhin/contracts';
import type { z } from 'zod';

import { clearRefreshToken, getDevice, saveRefreshToken } from './device';
import { accessExpiry, session } from './session';

/**
 * Server menjawab dengan galat (4xx/5xx). `error` null bila badan galat tidak sesuai kontrak; `code` tetap
 * menyimpan kode mentah (tolerant reader: kode baru dari server sebelum kontrak klien diperbarui).
 */
export class ApiFailure extends Error {
  readonly code: string | null;
  constructor(
    readonly status: number,
    readonly error: ApiError | null,
    rawCode: string | null = null,
  ) {
    super(error?.code ?? rawCode ?? `HTTP ${String(status)}`);
    this.code = error?.code ?? rawCode;
  }
}

const rawCodeOf = (json: unknown) =>
  typeof json === 'object' && json !== null && 'code' in json && typeof json.code === 'string'
    ? json.code
    : null;

/** Tidak ada jawaban (offline, timeout): hasil di server belum pasti. */
export class NetworkFailure extends Error {}

/** Respons 2xx tidak cocok dengan kontrak (versi aplikasi dan server berbeda). Hasil di server belum pasti. */
export class ResponseMismatch extends Error {}

/** `anonymous`: tanpa header `Authorization` (login backoffice, refresh/logout backoffice, CORE_IAM-005). */
export type Auth = { device: string } | { bearer: string } | { anonymous: true };

interface Request<S extends z.ZodType> {
  auth: Auth;
  schema: S;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  /** Sudah dalam bentuk JSON wire (hasil `Schema.encode`). */
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

interface ApiEnv {
  DEV: boolean;
  VITE_API_MOCK?: string;
  VITE_API_BASE_URL?: string;
}

/** MSW = default dev & test; `VITE_API_MOCK=0` → API nyata. Build produksi selalu API nyata. */
export const isMockMode = (env: ApiEnv = import.meta.env) => env.DEV && env.VITE_API_MOCK !== '0';
// Ditulis langsung (bukan lewat isMockMode) agar build produksi membuang impor MSW di main.tsx.
export const isMockApi = import.meta.env.DEV && import.meta.env.VITE_API_MOCK !== '0';

/** Default dev (`dev:api`): API lokal. Produksi tanpa `VITE_API_BASE_URL` = origin halaman (`/api` relatif). */
export const DEV_API_BASE_URL = 'http://localhost:3000';

/**
 * Origin API. Mock: origin halaman (diintersep MSW). Nyata: `VITE_API_BASE_URL`; default dev `:3000`, default
 * produksi origin halaman (API di belakang reverse proxy yang sama). Nilai kosong = origin halaman (proxy `/api`).
 */
export function apiBaseUrl(env: ApiEnv = import.meta.env): string {
  if (isMockMode(env)) return window.location.origin;
  const base = (env.VITE_API_BASE_URL ?? (env.DEV ? DEV_API_BASE_URL : '')).replace(/\/+$/, '');
  return base === '' ? window.location.origin : base;
}

const authHeader = (a: Exclude<Auth, { anonymous: true }>) =>
  'device' in a ? `${AUTH_SCHEME.device} ${a.device}` : `${AUTH_SCHEME.bearer} ${a.bearer}`;

/** Refresh proaktif bila access token tinggal kurang dari ini (PLATFORM-005: ±1 mnt sebelum `exp`). */
export const REFRESH_EARLY_MS = 60_000;

const is401 = (e: unknown) => e instanceof ApiFailure && e.status === 401;

/**
 * Satu pintu ke API `/api`. Respons divalidasi skema kontrak (codec Rupiah → bigint); skema respons `z.object`
 * membuang field yang belum dikenal klien (tolerant reader), field wajib yang hilang/salah tipe = `ResponseMismatch`.
 *
 * Bearer milik sesi PIN yang berjalan (PLATFORM-005): token hampir habis → refresh dulu; 401 → refresh sekali
 * (single-flight) lalu kirim ulang sekali dengan header yang sama (Idempotency-Key ikut). Refresh ditolak atau 401
 * lagi → sesi berakhir (`rejected`, CORE_IAM-003), keranjang tetap di IndexedDB. Token sesi lama (mis. 401 lambat
 * milik Sari setelah Rina login) tidak pernah menyentuh sesi yang sekarang.
 */
export async function api<S extends z.ZodType>(path: string, r: Request<S>): Promise<z.output<S>> {
  const current = session.get();
  if (!('bearer' in r.auth) || current?.accessToken !== r.auth.bearer) return send(path, r);
  const sid = session.id();
  let token = r.auth.bearer;
  if (current.expiresAt - Date.now() < REFRESH_EARLY_MS)
    token = (await refreshAccess(sid, token).catch(() => null)) ?? token;
  try {
    return await send(path, { ...r, auth: { bearer: token } });
  } catch (e) {
    if (!is401(e)) throw e;
    const next = await refreshAccess(sid, token);
    if (next === null) throw e;
    try {
      return await send(path, { ...r, auth: { bearer: next } });
    } catch (again) {
      if (is401(again)) session.clear('rejected', sid);
      throw again;
    }
  }
}

let inflight: { sid: number; p: Promise<string | null> } | null = null;

/**
 * Access token baru untuk sesi `sid` (single-flight: semua 401 bersamaan menunggu satu `POST /auth/refresh`).
 * `null` = sesi sudah berakhir atau refresh ditolak (401 → sesi diakhiri). Galat lain (offline, 5xx) dilempar dan
 * sesi tetap; refresh token lama masih bisa dipakai sekali dalam masa tenggang server.
 */
export function refreshAccess(sid: number, stale: string): Promise<string | null> {
  const s = session.get();
  if (s === null || session.id() !== sid) return Promise.resolve(null);
  if (s.accessToken !== stale) return Promise.resolve(s.accessToken);
  if (inflight?.sid !== sid) {
    const p = rotate(sid).finally(() => {
      if (inflight?.p === p) inflight = null;
    });
    inflight = { sid, p };
  }
  return inflight.p;
}

async function rotate(sid: number): Promise<string | null> {
  const dev = await getDevice();
  const stored = dev?.refreshToken;
  if (!dev || !stored || Date.parse(dev.refreshExpiresAt ?? '') <= Date.now()) {
    session.clear('rejected', sid);
    return null;
  }
  try {
    const res = await send('/auth/refresh', {
      method: 'POST',
      auth: { device: dev.token },
      body: RefreshRequestSchema.encode({ refreshToken: stored }),
      schema: RefreshResponseSchema,
    });
    // Sesi berganti selama refresh (Kunci → staf lain login): jangan timpa refresh token milik sesi baru.
    if (session.id() !== sid) return null;
    await saveRefreshToken(res.refreshToken, res.refreshExpiresAt);
    return session.renew(sid, res.accessToken, accessExpiry(res.expiresIn))
      ? res.accessToken
      : null;
  } catch (e) {
    if (!is401(e) || session.id() !== sid) throw e;
    session.clear('rejected', sid);
    await clearRefreshToken();
    return null;
  }
}

async function send<S extends z.ZodType>(path: string, r: Request<S>): Promise<z.output<S>> {
  const headers = new Headers(r.headers);
  if (!('anonymous' in r.auth)) headers.set('Authorization', authHeader(r.auth));
  if (r.body !== undefined) headers.set('Content-Type', 'application/json');

  const abort = new AbortController();
  const timer = setTimeout(() => {
    abort.abort();
  }, r.timeoutMs ?? 15_000);
  let res: Response;
  let json: unknown;
  try {
    res = await fetch(`${apiBaseUrl()}${API_PREFIX}${path}`, {
      method: r.method ?? 'GET',
      headers,
      body: r.body === undefined ? undefined : JSON.stringify(r.body),
      signal: abort.signal,
    });
    json = await res.json().catch(() => null);
  } catch (e) {
    throw new NetworkFailure(e instanceof Error ? e.message : 'network');
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const parsed = ApiErrorSchema.safeParse(json);
    throw new ApiFailure(res.status, parsed.success ? parsed.data : null, rawCodeOf(json));
  }
  const parsed = r.schema.safeParse(json);
  if (!parsed.success) throw new ResponseMismatch(`${path}: ${parsed.error.message}`);
  return parsed.data;
}

/** Header Bearer dari sesi PIN; tanpa sesi → server menjawab 401 dan UI kembali ke layar PIN. */
export const bearerAuth = (): Auth => ({ bearer: session.get()?.accessToken ?? '' });
