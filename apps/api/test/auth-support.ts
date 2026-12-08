// Kunci JWT uji (dibuat per proses test, tidak pernah disimpan) + konfigurasi API untuk test HTTP.
import { generateKeyPairSync, randomBytes } from 'node:crypto';

import { loadApiConfig } from '../src/platform/config/api-config.js';
import type { ApiConfig } from '../src/platform/config/api-config.js';

/** Satu entri keyring `kid:<base64 PKCS#8 Ed25519>`. */
export function testKeyEntry(kid: string): string {
  const der = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' });
  return `${kid}:${der.toString('base64')}`;
}

export const TEST_KEYS = testKeyEntry('test-1');
/** Kunci HMAC log login uji (CORE_IAM-005). */
export const TEST_LOG_KEY = randomBytes(32);

/**
 * Relay & worker mati kecuali test memberi `OUTBOX_RELAY=on` + `SYS_RELAY_DATABASE_URL` (outbox-relay-host.int.test)
 * atau `OUTBOX_WORKER=on` + `SYS_BOSS_DATABASE_URL` (app.bootstrap.int.test).
 */
export function testConfig(databaseUrl: string, env: Record<string, string> = {}): ApiConfig {
  return loadApiConfig({
    DATABASE_URL: databaseUrl,
    AUTH_JWT_KEYS: TEST_KEYS,
    LOGIN_LOG_HMAC_KEY: TEST_LOG_KEY.toString('base64'),
    OUTBOX_RELAY: 'off',
    OUTBOX_WORKER: 'off',
    ...env,
  });
}
