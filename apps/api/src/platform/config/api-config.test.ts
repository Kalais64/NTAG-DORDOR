// PLATFORM-006 (temuan supervisor #1): relay outbox wajib dikonfigurasi; lupa set env = gagal start, bukan senyap.
import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { loadApiConfig } from './api-config.js';

const der = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' });
const BASE = {
  DATABASE_URL: 'postgres://app:x@127.0.0.1:5433/seduhin_dev',
  AUTH_JWT_KEYS: `k1:${der.toString('base64')}`,
};
const RELAY = 'postgres://sys_relay:x@127.0.0.1:5433/seduhin_dev';

describe('loadApiConfig — relay outbox', () => {
  it('SYS_RELAY_DATABASE_URL wajib bila OUTBOX_RELAY tidak diset (default on)', () => {
    expect(() => loadApiConfig(BASE)).toThrow(/SYS_RELAY_DATABASE_URL/);
    expect(() => loadApiConfig({ ...BASE, OUTBOX_RELAY: 'on' })).toThrow(/SYS_RELAY_DATABASE_URL/);
  });

  it('URL relay ada → relay hidup dengan URL tersebut', () => {
    const c = loadApiConfig({ ...BASE, SYS_RELAY_DATABASE_URL: RELAY });
    expect(c.relayDatabaseUrl).toBe(RELAY);
    expect(c.outboxPollMs).toBe(1000);
  });

  it('OUTBOX_RELAY=off → URL boleh absen; bila ada pun relay tetap mati', () => {
    expect(loadApiConfig({ ...BASE, OUTBOX_RELAY: 'off' }).relayDatabaseUrl).toBeUndefined();
    expect(
      loadApiConfig({ ...BASE, OUTBOX_RELAY: 'off', SYS_RELAY_DATABASE_URL: RELAY })
        .relayDatabaseUrl,
    ).toBeUndefined();
  });

  it.each([
    ['OUTBOX_RELAY', 'false'],
    ['OUTBOX_RELAY', ''],
    ['SYS_RELAY_DATABASE_URL', 'http://sys_relay@127.0.0.1/seduhin'],
    ['SYS_RELAY_DATABASE_URL', 'bukan-url'],
    ['OUTBOX_POLL_MS', '50'],
  ])('nilai tidak valid %s=%j ditolak saat parse', (key, value) => {
    expect(() => loadApiConfig({ ...BASE, SYS_RELAY_DATABASE_URL: RELAY, [key]: value })).toThrow(
      new RegExp(key),
    );
  });

  it('pesan galat tidak membocorkan nilai env', () => {
    let msg = '';
    try {
      loadApiConfig({ ...BASE, SYS_RELAY_DATABASE_URL: 'http://sys_relay:rahasia@h/db' });
    } catch (err) {
      msg = String(err);
    }
    expect(msg).toMatch(/SYS_RELAY_DATABASE_URL/);
    expect(msg).not.toContain('rahasia');
  });
});
