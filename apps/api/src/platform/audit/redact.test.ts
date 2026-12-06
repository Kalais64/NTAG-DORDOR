// PLATFORM-011 AC2 (bagian murni): redaksi per segmen nama kunci.
import { describe, expect, it } from 'vitest';

import { AUDIT_ACTIONS, auditActionSpec } from './actions.js';
import { REDACTED, isSecretKey, keySegments, redactSecrets } from './redact.js';

describe('redactSecrets', () => {
  it.each([
    ['pin', true],
    ['newPin', true],
    ['pin_hash', true],
    ['refresh_token', true],
    ['refreshTokens', true],
    ['apiKey', true],
    ['api_key', true],
    ['API-Keys', true],
    ['clientSecret', true],
    ['password', true],
    ['db.password', true],
    ['passwordHashes', true],
    ['credentials', true],
    ['note', false],
    ['pinStatus', false],
    ['token_version', false],
    ['shipping', false],
    ['opinion', false],
    ['hashtag', false],
    ['key', false],
    ['credentialId', false],
    ['', false],
  ])('%s → rahasia %s', (key, secret) => {
    expect(isSecretKey(key)).toBe(secret);
  });

  it('memecah segmen camelCase, _, -, . dan akronim', () => {
    expect(keySegments('APIKey_value-x.y')).toEqual(['api', 'key', 'value', 'x', 'y']);
  });

  it('contoh AC2: bertingkat, seluruh nilai disamarkan, input tidak diubah', () => {
    const after = {
      pin: '1',
      newPin: '2',
      pin_hash: 'h',
      refresh_token: 't',
      refreshTokens: ['t'],
      nested: { apiKey: 'x', api_key: 'y', clientSecret: 'z', note: 'ok' },
      pinStatus: 'locked',
      token_version: 3,
      shipping: 'x',
      opinion: 'y',
      hashtag: 'z',
      list: [{ password: 'p', name: 'n' }],
    };
    const copy = structuredClone(after);
    expect(redactSecrets(after)).toEqual({
      pin: REDACTED,
      newPin: REDACTED,
      pin_hash: REDACTED,
      refresh_token: REDACTED,
      refreshTokens: REDACTED,
      nested: { apiKey: REDACTED, api_key: REDACTED, clientSecret: REDACTED, note: 'ok' },
      pinStatus: 'locked',
      token_version: 3,
      shipping: 'x',
      opinion: 'y',
      hashtag: 'z',
      list: [{ password: REDACTED, name: 'n' }],
    });
    expect(after).toEqual(copy);
  });
});

describe('katalog action', () => {
  it('isi awal = action yang dipakai di apps/api; lookup tidak tertipu prototipe', () => {
    expect(Object.keys(AUDIT_ACTIONS).sort()).toEqual(['auth.pin_locked', 'tenant.provision']);
    expect(auditActionSpec('tenant.provision')?.writer).toBe('sys_fn');
    expect(auditActionSpec('toString')).toBeUndefined();
    expect(auditActionSpec('__proto__')).toBeUndefined();
  });
});
