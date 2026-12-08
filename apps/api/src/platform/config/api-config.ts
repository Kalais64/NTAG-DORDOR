import { z } from 'zod';

import { parseKeyring } from '../auth/keyring.js';
import type { Keyring } from '../auth/keyring.js';

/** Konfigurasi runtime API dari env. Gagal parse = proses berhenti saat startup (tanpa nilai rahasia default). */
const EnvSchema = z.object({
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  API_HOST: z.string().min(1).default('127.0.0.1'),
  /** Role `app` (NOBYPASSRLS, bukan owner). */
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** Daftar origin dipisah koma; default = Vite dev `apps/staff`. */
  API_CORS_ORIGINS: z.string().default('http://localhost:5173'),
  /** Lama menunggu permintaan paralel berkunci idempotensi sama sebelum 409 (PLATFORM-003). */
  /** Keyring JWT `kid:<base64 PKCS#8 Ed25519>[,…]`, kunci pertama aktif (CORE_IAM-001). Wajib, tanpa default. */
  AUTH_JWT_KEYS: z.string().min(1),
  /**
   * Kunci HMAC-SHA256 email di log `auth.login_failed` (CORE_IAM-005, ADR-002 Adendum 3 butir 7c): base64 ≥32 byte,
   * berbeda per lingkungan. Wajib, tanpa default.
   */
  LOGIN_LOG_HMAC_KEY: z
    .string()
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
    .refine((v) => Buffer.from(v, 'base64').length >= 32),
  API_IDEMPOTENCY_LOCK_TIMEOUT_MS: z.coerce.number().int().min(10).max(60_000).default(5000),
  /** Login `sys_relay` untuk relay outbox (PLATFORM-006). Wajib kecuali `OUTBOX_RELAY=off`. */
  SYS_RELAY_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  /** `off` hanya untuk test/e2e tanpa relay (event tidak terbit). */
  OUTBOX_RELAY: z.enum(['on', 'off']).default('on'),
  /** Poll cadangan relay; bangun utama = in-process setelah commit. */
  OUTBOX_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
  /** Login `sys_boss` (pemilik pgboss: pemeliharaan, queue) untuk worker event (PLATFORM-007). Wajib kecuali `OUTBOX_WORKER=off`. */
  SYS_BOSS_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  /** `off` hanya untuk test/e2e tanpa worker (job menunggu di queue). */
  OUTBOX_WORKER: z.enum(['on', 'off']).default('on'),
});
/** Lupa set URL relay = gagal start, bukan event yang diam-diam tak pernah terbit. */
const CheckedEnvSchema = EnvSchema.refine(
  (e) => e.OUTBOX_RELAY === 'off' || e.SYS_RELAY_DATABASE_URL !== undefined,
  { path: ['SYS_RELAY_DATABASE_URL'] },
)
  .refine((e) => e.OUTBOX_WORKER === 'off' || e.SYS_BOSS_DATABASE_URL !== undefined, {
    path: ['SYS_BOSS_DATABASE_URL'],
  })
  // Worker mati = queue tidak dibuat; relay hidup akan gagal `send` dan me-rollback setiap batch.
  .refine((e) => e.OUTBOX_WORKER === 'on' || e.OUTBOX_RELAY === 'off', { path: ['OUTBOX_WORKER'] });

export interface ApiConfig {
  port: number;
  host: string;
  databaseUrl: string;
  corsOrigins: string[];
  idempotencyLockTimeoutMs: number;
  keyring: Keyring;
  loginLogHmacKey: Buffer;
  /** `undefined` = relay dimatikan eksplisit (`OUTBOX_RELAY=off`). */
  relayDatabaseUrl: string | undefined;
  outboxPollMs: number;
  /** `undefined` = worker dimatikan eksplisit (`OUTBOX_WORKER=off`). */
  bossDatabaseUrl: string | undefined;
}

export const API_CONFIG = Symbol('API_CONFIG');

export function loadApiConfig(env: NodeJS.ProcessEnv): ApiConfig {
  const parsed = CheckedEnvSchema.safeParse(env);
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
    keyring: parseKeyring(e.AUTH_JWT_KEYS),
    loginLogHmacKey: Buffer.from(e.LOGIN_LOG_HMAC_KEY, 'base64'),
    relayDatabaseUrl: e.OUTBOX_RELAY === 'off' ? undefined : e.SYS_RELAY_DATABASE_URL,
    outboxPollMs: e.OUTBOX_POLL_MS,
    bossDatabaseUrl: e.OUTBOX_WORKER === 'off' ? undefined : e.SYS_BOSS_DATABASE_URL,
  };
}
