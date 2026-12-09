import { describe, expect, it } from 'vitest';

import { ApiErrorSchema, ERROR_STATUS } from '../common/http.js';
import {
  BackofficeAccessClaimsSchema,
  BackofficeLoginRequestSchema,
  BackofficeLoginResponseSchema,
  BackofficeMeResponseSchema,
  LoginTicketClaimsSchema,
  LogoutRequestSchema,
  RefreshRequestSchema,
  SelectTenantRequestSchema,
} from './index.js';

const ID = '019300aa-0000-7000-8000-000000000001';
// Bentuk JWT dibangun saat runtime (tanpa literal token di repo; gitleaks rule `jwt`).
const b64url = (o: object) =>
  btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const JWT = [b64url({ alg: 'EdDSA' }), b64url({ typ: 'refresh' }), b64url({ s: 1 })].join('.');
const SESSION = {
  accessToken: 'a',
  expiresIn: 900,
  refreshToken: JWT,
  refreshExpiresAt: '2026-12-15T00:00:00Z',
};

describe('kontrak login backoffice (CORE_IAM-005)', () => {
  it('email dinormalkan trim + huruf kecil; body strict; sandi 1–128', () => {
    expect(BackofficeLoginRequestSchema.parse({ email: ' Rina@Kota.id', password: 'x' })).toEqual({
      email: 'rina@kota.id',
      password: 'x',
    });
    for (const bad of [
      { email: 'rina@kota.id', password: '' },
      { email: 'rina@kota.id', password: 'x'.repeat(129) },
      { email: 'bukan-email', password: 'x' },
      { email: `${'a'.repeat(250)}@k.id`, password: 'x' },
      { email: 'rina@kota.id', password: 'x', tenantId: ID },
    ])
      expect(BackofficeLoginRequestSchema.safeParse(bad).success).toBe(false);
  });

  it('respons login: sesi atau pilih brand (≥2); select-tenant strict', () => {
    expect(BackofficeLoginResponseSchema.parse({ next: 'session', ...SESSION }).next).toBe(
      'session',
    );
    const pick = {
      next: 'select_tenant',
      tenants: [
        { tenantId: ID, name: 'A', loginTicket: JWT },
        { tenantId: ID, name: 'C', loginTicket: JWT },
      ],
    };
    expect(BackofficeLoginResponseSchema.parse(pick)).toEqual(pick);
    expect(
      BackofficeLoginResponseSchema.safeParse({ ...pick, tenants: pick.tenants.slice(1) }).success,
    ).toBe(false);
    expect(
      BackofficeLoginResponseSchema.safeParse({ next: 'session', ...SESSION, expiresIn: 60 })
        .success,
    ).toBe(false);
    // Tenant hanya dari tiket bertanda tangan (QA-E3-02): `tenantId` di body → 400.
    expect(SelectTenantRequestSchema.parse({ loginTicket: JWT })).toEqual({ loginTicket: JWT });
    expect(SelectTenantRequestSchema.safeParse({ loginTicket: JWT, tenantId: ID }).success).toBe(
      false,
    );
    expect(SelectTenantRequestSchema.safeParse({ loginTicket: 'opaque' }).success).toBe(false);
  });

  it('refresh/logout menerima token opaque PIN (43) atau JWT backoffice, selain itu ditolak', () => {
    for (const S of [RefreshRequestSchema, LogoutRequestSchema]) {
      expect(S.safeParse({ refreshToken: 'A'.repeat(43) }).success).toBe(true);
      expect(S.safeParse({ refreshToken: JWT }).success).toBe(true);
      expect(S.safeParse({ refreshToken: 'A'.repeat(44) }).success).toBe(false);
    }
  });

  it('klaim: access backoffice ≠ PIN, tiket bukan access token', () => {
    const access = { kind: 'backoffice', sub: ID, tid: ID, aid: ID };
    expect(BackofficeAccessClaimsSchema.parse(access)).toEqual(access);
    expect(BackofficeAccessClaimsSchema.safeParse({ ...access, kind: 'pos_pin' }).success).toBe(
      false,
    );
    const ticket = { typ: 'login_ticket', aid: ID, tokenVersion: 1, jti: ID };
    expect(LoginTicketClaimsSchema.parse(ticket)).toEqual(ticket);
    expect(BackofficeAccessClaimsSchema.safeParse(ticket).success).toBe(false);
  });

  it('/bo/me memuat tenant + outlet dengan izin', () => {
    const me = {
      user: { id: ID, displayName: 'Rina' },
      account: { email: 'rina@kota.id' },
      tenant: { id: ID, name: 'Kota', status: 'suspended' },
      outlets: [
        {
          id: ID,
          code: 'SNP',
          name: 'Senopati',
          status: 'active',
          roleCode: 'owner',
          permissions: [],
        },
      ],
    };
    expect(BackofficeMeResponseSchema.parse(me)).toEqual(me);
  });

  it('galat: 403 baru; LOGIN_FAILED 401 tanpa details; INVALID_CREDENTIALS PIN tetap wajib details', () => {
    expect(ERROR_STATUS.PASSWORD_CHANGE_REQUIRED).toBe(403);
    expect(ERROR_STATUS.NO_ACTIVE_MEMBERSHIP).toBe(403);
    expect(ERROR_STATUS.NOT_A_MEMBER).toBe(403);
    expect(ERROR_STATUS.LOGIN_FAILED).toBe(401);
    expect(ApiErrorSchema.safeParse({ code: 'LOGIN_FAILED', message: 'm' }).success).toBe(true);
    expect(ApiErrorSchema.safeParse({ code: 'INVALID_CREDENTIALS', message: 'm' }).success).toBe(
      false,
    );
    expect(
      ApiErrorSchema.safeParse({
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'm',
        details: { changeTicket: JWT },
      }).success,
    ).toBe(true);
    expect(
      ApiErrorSchema.safeParse({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'm' }).success,
    ).toBe(false);
  });
});
