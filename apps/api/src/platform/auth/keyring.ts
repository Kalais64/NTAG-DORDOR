import { createPrivateKey, createPublicKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

export interface SigningKey {
  kid: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

/** Keyring JWT: kunci pertama = aktif (menandatangani); sisanya hanya memverifikasi (masa rotasi). */
export interface Keyring {
  active: SigningKey;
  byKid: ReadonlyMap<string, SigningKey>;
}

const KID = /^[A-Za-z0-9._-]{1,32}$/;

/**
 * Parse env `AUTH_JWT_KEYS` = `kid:<base64 PKCS#8 DER Ed25519>[,kid:...]`. Buat kunci:
 * `node -e "console.log(require('crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'der'}).toString('base64'))"`
 */
export function parseKeyring(spec: string): Keyring {
  const keys: SigningKey[] = [];
  for (const entry of spec
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')) {
    const sep = entry.indexOf(':');
    const kid = entry.slice(0, sep);
    if (sep < 1 || !KID.test(kid))
      throw new Error(`AUTH_JWT_KEYS: kid tidak sah pada entri ke-${String(keys.length + 1)}`);
    const privateKey = createPrivateKey({
      key: Buffer.from(entry.slice(sep + 1), 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
    if (privateKey.asymmetricKeyType !== 'ed25519')
      throw new Error(`AUTH_JWT_KEYS: kunci ${kid} bukan Ed25519`);
    if (keys.some((k) => k.kid === kid)) throw new Error(`AUTH_JWT_KEYS: kid ${kid} ganda`);
    keys.push({ kid, privateKey, publicKey: createPublicKey(privateKey) });
  }
  const [active] = keys;
  if (!active) throw new Error('AUTH_JWT_KEYS kosong');
  return { active, byKid: new Map(keys.map((k) => [k.kid, k])) };
}
