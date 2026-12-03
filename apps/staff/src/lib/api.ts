import { ApiErrorSchema, AUTH_SCHEME, type ApiError } from '@seduhin/contracts';
import type { z } from 'zod';

import { session } from './session';

/** Server menjawab dengan galat bernama (4xx/5xx). */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly error: ApiError | null,
  ) {
    super(error?.code ?? `HTTP ${String(status)}`);
  }
}

/** Tidak ada jawaban (offline, timeout): hasil di server belum pasti. */
export class NetworkFailure extends Error {}

export type Auth = { device: string } | { bearer: string };

interface Request<S extends z.ZodType> {
  auth: Auth;
  schema: S;
  method?: 'GET' | 'POST';
  /** Sudah dalam bentuk JSON wire (hasil `Schema.encode`). */
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

const authHeader = (a: Auth) =>
  'device' in a ? `${AUTH_SCHEME.device} ${a.device}` : `${AUTH_SCHEME.bearer} ${a.bearer}`;

/** Satu pintu ke API `/api`. Respons divalidasi skema kontrak (codec Rupiah → bigint). */
export async function api<S extends z.ZodType>(path: string, r: Request<S>): Promise<z.output<S>> {
  const headers = new Headers(r.headers);
  headers.set('Authorization', authHeader(r.auth));
  if (r.body !== undefined) headers.set('Content-Type', 'application/json');

  let res: Response;
  try {
    const call = fetch(new URL(`/api${path}`, window.location.origin), {
      method: r.method ?? 'GET',
      headers,
      body: r.body === undefined ? undefined : JSON.stringify(r.body),
    });
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error('timeout'));
      }, r.timeoutMs ?? 15_000);
    });
    res = await Promise.race([call, timeout]);
  } catch (e) {
    throw new NetworkFailure(e instanceof Error ? e.message : 'network');
  }

  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsed = ApiErrorSchema.safeParse(json);
    // Token PIN habis/dicabut → kembali ke layar PIN; keranjang tetap di IndexedDB.
    if (res.status === 401 && 'bearer' in r.auth) session.clear();
    throw new ApiFailure(res.status, parsed.success ? parsed.data : null);
  }
  return r.schema.parse(json);
}

/** Header Bearer dari sesi PIN; tanpa sesi → server menjawab 401 dan UI kembali ke layar PIN. */
export const bearerAuth = (): Auth => ({ bearer: session.get()?.accessToken ?? '' });

export const isMockApi = import.meta.env.DEV && import.meta.env.VITE_API_MOCK !== '0';
