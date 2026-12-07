import { API_PREFIX, ApiErrorSchema, AUTH_SCHEME, type ApiError } from '@seduhin/contracts';
import type { z } from 'zod';

import { session } from './session';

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

const authHeader = (a: Auth) =>
  'device' in a ? `${AUTH_SCHEME.device} ${a.device}` : `${AUTH_SCHEME.bearer} ${a.bearer}`;

/**
 * Satu pintu ke API `/api`. Respons divalidasi skema kontrak (codec Rupiah → bigint); skema respons `z.object`
 * membuang field yang belum dikenal klien (tolerant reader), field wajib yang hilang/salah tipe = `ResponseMismatch`.
 */
export async function api<S extends z.ZodType>(path: string, r: Request<S>): Promise<z.output<S>> {
  const headers = new Headers(r.headers);
  headers.set('Authorization', authHeader(r.auth));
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
    // Token PIN habis, staf dinonaktifkan/dicabut dari outlet (CORE_IAM-003) → kembali ke layar PIN, tanpa
    // kirim ulang otomatis; keranjang tetap di IndexedDB.
    if (res.status === 401 && 'bearer' in r.auth) session.clear('rejected');
    throw new ApiFailure(res.status, parsed.success ? parsed.data : null, rawCodeOf(json));
  }
  const parsed = r.schema.safeParse(json);
  if (!parsed.success) throw new ResponseMismatch(`${path}: ${parsed.error.message}`);
  return parsed.data;
}

/** Header Bearer dari sesi PIN; tanpa sesi → server menjawab 401 dan UI kembali ke layar PIN. */
export const bearerAuth = (): Auth => ({ bearer: session.get()?.accessToken ?? '' });
