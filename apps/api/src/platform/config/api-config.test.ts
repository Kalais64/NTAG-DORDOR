// PLATFORM-006 (temuan supervisor #1): relay outbox wajib dikonfigurasi; lupa set env = gagal start, bukan senyap.
import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { loadApiConfig } from './api-config.js';

const der = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' });
const BOSS = 'postgres://sys_boss:x@127.0.0.1:5433/seduhin_dev';
// Worker (PLATFORM-007) dikonfigurasi di BASE agar test relay hanya menguji relay.
const BASE = {
  DATABASE_URL: 'postgres://app:x@127.0.0.1:5433/seduhin_dev',
  AUTH_JWT_KEYS: `k1:${der.toString('base64')}`,
  LOGIN_LOG_HMAC_KEY: Buffer.alloc(32, 7).toString('base64'),
  SYS_BOSS_DATABASE_URL: BOSS,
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

describe('loadApiConfig — worker event (PLATFORM-007)', () => {
  const noBoss = {
    DATABASE_URL: BASE.DATABASE_URL,
    AUTH_JWT_KEYS: BASE.AUTH_JWT_KEYS,
    LOGIN_LOG_HMAC_KEY: BASE.LOGIN_LOG_HMAC_KEY,
    SYS_RELAY_DATABASE_URL: RELAY,
  };

  it('SYS_BOSS_DATABASE_URL wajib bila OUTBOX_WORKER tidak diset (default on)', () => {
    expect(() => loadApiConfig(noBoss)).toThrow(/SYS_BOSS_DATABASE_URL/);
    expect(() => loadApiConfig({ ...noBoss, OUTBOX_WORKER: 'on' })).toThrow(
      /SYS_BOSS_DATABASE_URL/,
    );
    expect(loadApiConfig({ ...noBoss, SYS_BOSS_DATABASE_URL: BOSS }).bossDatabaseUrl).toBe(BOSS);
  });

  it('OUTBOX_WORKER=off → URL boleh absen; bila ada pun worker tetap mati', () => {
    const off = { ...noBoss, OUTBOX_RELAY: 'off', OUTBOX_WORKER: 'off' };
    expect(loadApiConfig(off).bossDatabaseUrl).toBeUndefined();
    expect(loadApiConfig({ ...off, SYS_BOSS_DATABASE_URL: BOSS }).bossDatabaseUrl).toBeUndefined();
  });

  it('OUTBOX_WORKER=off wajib bersama OUTBOX_RELAY=off (relay tanpa queue = batch selalu rollback)', () => {
    expect(() => loadApiConfig({ ...noBoss, OUTBOX_WORKER: 'off' })).toThrow(/OUTBOX_WORKER/);
    expect(() =>
      loadApiConfig({
        ...noBoss,
        OUTBOX_RELAY: 'on',
        OUTBOX_WORKER: 'off',
        SYS_BOSS_DATABASE_URL: BOSS,
      }),
    ).toThrow(/OUTBOX_WORKER/);
    expect(loadApiConfig({ ...noBoss, OUTBOX_RELAY: 'off', OUTBOX_WORKER: 'off' })).toMatchObject({
      relayDatabaseUrl: undefined,
      bossDatabaseUrl: undefined,
    });
  });

  it.each([
    ['OUTBOX_WORKER', 'false'],
    ['SYS_BOSS_DATABASE_URL', 'http://sys_boss@127.0.0.1/seduhin'],
  ])('nilai tidak valid %s=%j ditolak saat parse', (key, value) => {
    expect(() => loadApiConfig({ ...noBoss, SYS_BOSS_DATABASE_URL: BOSS, [key]: value })).toThrow(
      new RegExp(key),
    );
  });
});

describe('loadApiConfig — LOGIN_LOG_HMAC_KEY (CORE_IAM-005)', () => {
  const ok = { ...BASE, OUTBOX_RELAY: 'off', OUTBOX_WORKER: 'off' };
  it('wajib, base64 ≥32 byte; nilai di-decode', () => {
    expect(loadApiConfig(ok).loginLogHmacKey).toEqual(Buffer.alloc(32, 7));
    for (const bad of [undefined, '', Buffer.alloc(31, 1).toString('base64'), 'bukan base64!!'])
      expect(() => loadApiConfig({ ...ok, LOGIN_LOG_HMAC_KEY: bad })).toThrow(/LOGIN_LOG_HMAC_KEY/);
  });
});
