import {
  ACCESS_TOKEN_TTL_SECONDS,
  AccessTokenClaimsSchema,
  BackofficeAccessClaimsSchema,
  BackofficeRefreshClaimsSchema,
  DeviceTokenClaimsSchema,
  LoginTicketClaimsSchema,
} from '@seduhin/contracts';
import type {
  AccessTokenClaims,
  BackofficeAccessClaims,
  BackofficeRefreshClaims,
  DeviceTokenClaims,
  LoginTicketClaims,
} from '@seduhin/contracts';
import type { z } from 'zod';
import { SignJWT, errors, jwtVerify } from 'jose';
import type { JWTHeaderParameters, JWTPayload } from 'jose';

import type { Clock } from '../clock/clock.js';
import type { Keyring } from './keyring.js';

const ALG = 'EdDSA';

/** Klaim yang ditandatangani (tanpa `iat`/`exp`; diisi penerbit). */
export type DeviceClaimsInput = Omit<DeviceTokenClaims, 'iat' | 'exp'>;
export type AccessClaimsInput = Omit<AccessTokenClaims, 'iat' | 'exp' | 'kind'>;
/** Tiket login 5 mnt sejak login (CORE_IAM-005); konstanta keamanan, bukan setelan. */
export const LOGIN_TICKET_TTL_SECONDS = 300;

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

  /** CORE_IAM-005: access token backoffice 15 mnt `{kind: backoffice, sub, tid, aid}`. */
  signBackofficeAccess(
    claims: Omit<BackofficeAccessClaims, 'iat' | 'exp' | 'kind'>,
  ): Promise<string> {
    const payload = BackofficeAccessClaimsSchema.parse({ ...claims, kind: 'backoffice' });
    return this.sign({ ...payload }, this.nowSeconds() + ACCESS_TOKEN_TTL_SECONDS);
  }

  /** Tiket login 5 mnt; masa berlaku sebenarnya ditegakkan `expires_at` grant di DB (sekali pakai). */
  signLoginTicket(claims: Omit<LoginTicketClaims, 'iat' | 'exp' | 'typ'>): Promise<string> {
    const payload = LoginTicketClaimsSchema.parse({ ...claims, typ: 'login_ticket' });
    return this.sign({ ...payload }, this.nowSeconds() + LOGIN_TICKET_TTL_SECONDS);
  }

  signBackofficeRefresh(
    claims: Omit<BackofficeRefreshClaims, 'iat' | 'exp' | 'typ' | 'kind'>,
    expiresAt: Date,
  ): Promise<string> {
    const payload = BackofficeRefreshClaimsSchema.parse({
      ...claims,
      typ: 'refresh',
      kind: 'backoffice',
    });
    return this.sign({ ...payload }, Math.floor(expiresAt.getTime() / 1000));
  }

  /** Klaim `typ` apa pun (perangkat, tiket, refresh) ditolak: tidak bisa dipakai sebagai Bearer backoffice. */
  async verifyBackofficeAccess(token: string): Promise<BackofficeAccessClaims | undefined> {
    const payload = await this.verify(token, ['exp', 'iat']);
    return payload?.typ === undefined
      ? this.parse(BackofficeAccessClaimsSchema, payload)
      : undefined;
  }

  async verifyLoginTicket(token: string): Promise<LoginTicketClaims | undefined> {
    return this.parse(LoginTicketClaimsSchema, await this.verify(token, ['exp', 'iat']));
  }

  async verifyBackofficeRefresh(token: string): Promise<BackofficeRefreshClaims | undefined> {
    return this.parse(BackofficeRefreshClaimsSchema, await this.verify(token, ['exp', 'iat']));
  }

  private parse<T>(schema: z.ZodType<T>, payload: JWTPayload | undefined): T | undefined {
    const parsed = schema.safeParse(payload);
    return parsed.success ? parsed.data : undefined;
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
