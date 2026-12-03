import { z } from 'zod';

/** Konfigurasi runtime API dari env. Gagal parse = proses berhenti saat startup (tanpa nilai rahasia default). */
const EnvSchema = z.object({
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  API_HOST: z.string().min(1).default('127.0.0.1'),
  /** Role `app` (NOBYPASSRLS, bukan owner). */
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** Daftar origin dipisah koma; default = Vite dev `apps/staff`. */
  API_CORS_ORIGINS: z.string().default('http://localhost:5173'),
  /** Lama menunggu permintaan paralel berkunci idempotensi sama sebelum 409 (PLATFORM-003). */
  API_IDEMPOTENCY_LOCK_TIMEOUT_MS: z.coerce.number().int().min(10).max(60_000).default(5000),
});

export interface ApiConfig {
  port: number;
  host: string;
  databaseUrl: string;
  corsOrigins: string[];
  idempotencyLockTimeoutMs: number;
}

export const API_CONFIG = Symbol('API_CONFIG');

export function loadApiConfig(env: NodeJS.ProcessEnv): ApiConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Konfigurasi API tidak valid: ${fields}`);
  }
  const e = parsed.data;
  return {
    port: e.API_PORT,
    host: e.API_HOST,
    databaseUrl: e.DATABASE_URL,
    corsOrigins: e.API_CORS_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter((o) => o !== ''),
    idempotencyLockTimeoutMs: e.API_IDEMPOTENCY_LOCK_TIMEOUT_MS,
  };
}
