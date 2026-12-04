import {
  ACCESS_TOKEN_TTL_SECONDS,
  AccessTokenClaimsSchema,
  DeviceTokenClaimsSchema,
} from '@seduhin/contracts';
import type { AccessTokenClaims, DeviceTokenClaims } from '@seduhin/contracts';
import { SignJWT, errors, jwtVerify } from 'jose';
import type { JWTHeaderParameters, JWTPayload } from 'jose';

import type { Clock } from '../clock/clock.js';
import type { Keyring } from './keyring.js';

const ALG = 'EdDSA';

/** Klaim yang ditandatangani (tanpa `iat`/`exp`; diisi penerbit). */
export type DeviceClaimsInput = Omit<DeviceTokenClaims, 'iat' | 'exp'>;
export type AccessClaimsInput = Omit<AccessTokenClaims, 'iat' | 'exp' | 'kind'>;

/**
 * Penerbit & pemverifikasi JWT (CORE_IAM-001): EdDSA (Ed25519), header `kid` dari keyring. Token perangkat tanpa
 * `exp` (dicabut lewat `device.token_version`); access token PIN 15 menit. Jenis token dibedakan klaim
 * (`typ: device` vs `kind: pos_pin`) dan divalidasi skema kontrak, jadi satu jenis tidak bisa dipakai sebagai yang lain.
 */
export class TokenService {
  constructor(
    private readonly keyring: Keyring,
    private readonly clock: Clock,
  ) {}

  private nowSeconds(): number {
    return Math.floor(this.clock.now().getTime() / 1000);
  }

  private sign(claims: JWTPayload, exp?: number): Promise<string> {
    const jwt = new SignJWT(claims)
      .setProtectedHeader({ alg: ALG, kid: this.keyring.active.kid })
      .setIssuedAt(this.nowSeconds());
    if (exp !== undefined) jwt.setExpirationTime(exp);
    return jwt.sign(this.keyring.active.privateKey);
  }

  signDevice(claims: DeviceClaimsInput): Promise<string> {
    return this.sign({ ...DeviceTokenClaimsSchema.parse(claims) });
  }

  signAccess(claims: AccessClaimsInput): Promise<{ token: string; expiresIn: number }> {
    const iat = this.nowSeconds();
    const payload = AccessTokenClaimsSchema.parse({ ...claims, kind: 'pos_pin' });
    return this.sign({ ...payload }, iat + ACCESS_TOKEN_TTL_SECONDS).then((token) => ({
      token,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    }));
  }

  /** `undefined` bila tanda tangan/kid/klaim tidak sah. */
  async verifyDevice(token: string): Promise<DeviceTokenClaims | undefined> {
    const payload = await this.verify(token, []);
    const parsed = DeviceTokenClaimsSchema.safeParse(payload);
    return parsed.success && payload?.exp === undefined ? parsed.data : undefined;
  }

  /** `undefined` bila tidak sah atau kedaluwarsa. */
  async verifyAccess(token: string): Promise<AccessTokenClaims | undefined> {
    const parsed = AccessTokenClaimsSchema.safeParse(await this.verify(token, ['exp', 'iat']));
    return parsed.success ? parsed.data : undefined;
  }

  private async verify(token: string, requiredClaims: string[]): Promise<JWTPayload | undefined> {
    const key = (header: JWTHeaderParameters) => {
      const k = header.kid === undefined ? undefined : this.keyring.byKid.get(header.kid);
      if (!k) throw new errors.JWKSNoMatchingKey();
      return k.publicKey;
    };
    try {
      const { payload } = await jwtVerify(token, key, {
        algorithms: [ALG],
        currentDate: this.clock.now(),
        requiredClaims,
      });
      return payload;
    } catch (err) {
      if (err instanceof errors.JOSEError) return undefined;
      throw err;
    }
  }
}
