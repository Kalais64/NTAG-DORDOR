import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { parseKeyring } from './keyring.js';
import { TokenService } from './tokens.js';

const entry = (kid: string, type: 'ed25519' | 'x25519' = 'ed25519') =>
  `${kid}:${generateKeyPairSync(type as 'ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'der' })
    .toString('base64')}`;
const ID = {
  tid: '01a22ee6-b000-7000-8000-000000a00000',
  oid: '01a22ee6-b000-7000-8000-000000a10000',
  did: '01a22ee6-b000-7000-8000-000000a1d001',
  sub: '01a22ee6-b000-7000-8000-000000a10001',
};
const device = { typ: 'device' as const, tid: ID.tid, oid: ID.oid, did: ID.did, ver: 1 };
const clock = {
  t: new Date('2026-12-04T02:00:00Z'),
  now() {
    return this.t;
  },
};
const payloadOf = (jwt: string) =>
  JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString()) as Record<
    string,
    unknown
  >;

describe('keyring AUTH_JWT_KEYS', () => {
  it('kunci pertama aktif; kid ganda / bukan Ed25519 / kosong / kid tidak sah ditolak', () => {
    const k = parseKeyring(`${entry('k2')},${entry('k1')}`);
    expect(k.active.kid).toBe('k2');
    expect([...k.byKid.keys()]).toEqual(['k2', 'k1']);
    expect(() => parseKeyring('')).toThrow(/kosong/);
    expect(() => parseKeyring(`${entry('a')},${entry('a')}`)).toThrow(/ganda/);
    expect(() => parseKeyring(entry('x', 'x25519'))).toThrow(/Ed25519/);
    expect(() => parseKeyring(entry('kid spasi'))).toThrow(/kid/);
  });
});

describe('TokenService', () => {
  const keys = parseKeyring(entry('k1'));
  const svc = new TokenService(keys, clock);

  it('token perangkat: EdDSA + kid, tanpa exp; terverifikasi; jenis lain ditolak', async () => {
    const t = await svc.signDevice(device);
    const header = JSON.parse(Buffer.from(t.split('.')[0] ?? '', 'base64url').toString()) as object;
    expect(header).toEqual({ alg: 'EdDSA', kid: 'k1' });
    expect(payloadOf(t).exp).toBeUndefined();
    expect(await svc.verifyDevice(t)).toMatchObject(device);
    expect(await svc.verifyAccess(t)).toBeUndefined();
  });

  it('access token: exp = iat + 900, kedaluwarsa tepat pada exp; bukan token perangkat', async () => {
    const { token, expiresIn } = await svc.signAccess({ ...ID, ver: 1 });
    expect(expiresIn).toBe(900);
    const p = payloadOf(token);
    expect(p).toMatchObject({ kind: 'pos_pin', sub: ID.sub, iat: clock.t.getTime() / 1000 });
    expect(Number(p.exp) - Number(p.iat)).toBe(900);
    expect(await svc.verifyDevice(token)).toBeUndefined();
    const at = (ms: number) =>
      new TokenService(keys, { now: () => new Date(clock.t.getTime() + ms) });
    expect(await at(899_000).verifyAccess(token)).toMatchObject({ sub: ID.sub });
    expect(await at(900_000).verifyAccess(token)).toBeUndefined();
  });

  it('klaim diubah (tanda tangan tidak cocok), kid tidak dikenal, token rusak → undefined', async () => {
    const t = await svc.signDevice(device);
    const [h, , s] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ ...device, ver: 9 })).toString('base64url');
    expect(await svc.verifyDevice(`${h ?? ''}.${forged}.${s ?? ''}`)).toBeUndefined();
    const other = new TokenService(parseKeyring(entry('asing')), clock);
    expect(await svc.verifyDevice(await other.signDevice(device))).toBeUndefined();
    expect(await svc.verifyDevice('bukan.jwt')).toBeUndefined();
  });

  it('rotasi: token kunci lama tetap sah selama kid lama masih di keyring (verifikasi saja)', async () => {
    const old = entry('lama');
    const before = new TokenService(parseKeyring(old), clock);
    const t = await before.signDevice(device);
    const after = new TokenService(parseKeyring(`${entry('baru')},${old}`), clock);
    expect(await after.verifyDevice(t)).toMatchObject(device);
    expect(payloadOf(await after.signDevice(device))).toMatchObject({ typ: 'device' });
    const retired = new TokenService(parseKeyring(entry('baru')), clock);
    expect(await retired.verifyDevice(t)).toBeUndefined();
  });
});
