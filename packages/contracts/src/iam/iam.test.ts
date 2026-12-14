import { describe, expect, it } from 'vitest';

import {
  E1_ACCESS_CLAIMS_SARI,
  E1_DEVICE_CLAIMS,
  E1_IDS,
  E1_PIN_LOGIN_SARI,
  E1_REFRESH_SARI,
  E1_STAFF,
} from '../fixtures/e1.js';
import {
  AccessTokenClaimsSchema,
  DeviceTokenClaimsSchema,
  LogoutRequestSchema,
  PERMISSION,
  PermissionCodeSchema,
  PinLoginRequestSchema,
  PinLoginResponseSchema,
  PinUnlockParamsSchema,
  PinUnlockRequestSchema,
  PinUnlockResponseSchema,
  RefreshRequestSchema,
  RefreshResponseSchema,
  StaffListResponseSchema,
  SyncRolesArgsSchema,
  SyncRolesResultSchema,
} from './index.js';

describe('iam contracts (CORE_IAM-001)', () => {
  it('fixture staf, login, dan klaim lolos skema', () => {
    for (const s of Object.values(E1_STAFF)) expect(StaffListResponseSchema.parse(s)).toEqual(s);
    expect(PinLoginResponseSchema.parse(E1_PIN_LOGIN_SARI)).toEqual(E1_PIN_LOGIN_SARI);
    for (const c of Object.values(E1_DEVICE_CLAIMS)) DeviceTokenClaimsSchema.parse(c);
    expect(AccessTokenClaimsSchema.parse(E1_ACCESS_CLAIMS_SARI).sub).toBe(E1_IDS.user.Sari);
  });

  it('POST /auth/pin: PIN 6 digit, body strict (tenantId/outletId → ditolak)', () => {
    const ok = { userId: E1_IDS.user.Sari, pin: '111111' };
    expect(PinLoginRequestSchema.parse(ok)).toEqual(ok);
    const bad = [
      { ...ok, tenantId: E1_IDS.tenant.A },
      { ...ok, outletId: E1_IDS.outlet.A_SNP },
      { ...ok, pin: '11111' },
      { ...ok, pin: '1111111' },
      { ...ok, pin: '11111a' },
      { ...ok, pin: 111111 },
      { ...ok, userId: 'sari' },
      { pin: '111111' },
    ];
    for (const b of bad) expect(PinLoginRequestSchema.safeParse(b).success).toBe(false);
  });

  it('GET /pos/staff: identitas outlet wajib (zona untuk jam buka kunci), zona di luar WIB/WITA/WIT ditolak', () => {
    const ok = E1_STAFF.B_SNP;
    expect(StaffListResponseSchema.parse(ok).outlet.timezone).toBe('Asia/Makassar');
    expect(StaffListResponseSchema.safeParse({ staff: ok.staff }).success).toBe(false);
    expect(
      StaffListResponseSchema.safeParse({
        ...ok,
        outlet: { ...ok.outlet, timezone: 'Asia/Singapore' },
      }).success,
    ).toBe(false);
  });

  it('respons login: expiresIn 900, izin berupa string', () => {
    const r = { ...E1_PIN_LOGIN_SARI };
    expect(PinLoginResponseSchema.safeParse({ ...r, expiresIn: 3600 }).success).toBe(false);
    expect(PinLoginResponseSchema.safeParse({ ...r, accessToken: '' }).success).toBe(false);
  });

  it('klaim token: jenis wajib cocok, ver positif', () => {
    const d = E1_DEVICE_CLAIMS.A_SNP_K1;
    expect(DeviceTokenClaimsSchema.safeParse({ ...d, typ: 'access' }).success).toBe(false);
    expect(DeviceTokenClaimsSchema.safeParse({ ...d, ver: 0 }).success).toBe(false);
    expect(AccessTokenClaimsSchema.safeParse(d).success).toBe(false);
    expect(AccessTokenClaimsSchema.safeParse({ ...E1_ACCESS_CLAIMS_SARI, kind: 'x' }).success).toBe(
      false,
    );
  });

  it('PLATFORM-005: refresh token 43 karakter base64url; body refresh/logout strict; respons membawa refresh token', () => {
    expect(RefreshResponseSchema.parse(E1_REFRESH_SARI)).toEqual(E1_REFRESH_SARI);
    const token = E1_PIN_LOGIN_SARI.refreshToken;
    for (const S of [RefreshRequestSchema, LogoutRequestSchema]) {
      expect(S.parse({ refreshToken: token })).toEqual({ refreshToken: token });
      const bad = [
        {},
        { refreshToken: token.slice(1) },
        { refreshToken: `${token}A` },
        { refreshToken: `${token.slice(1)}=` },
        { refreshToken: `${token.slice(1)}+` },
        { refreshToken: token, tenantId: E1_IDS.tenant.A },
        { refreshToken: token, deviceId: E1_IDS.device.A_SNP_K1 },
      ];
      for (const b of bad) expect(S.safeParse(b).success).toBe(false);
    }
    // Wajib dan harus sah (PLATFORM-005).
    for (const k of ['refreshToken', 'refreshExpiresAt'])
      expect(
        PinLoginResponseSchema.safeParse({ ...E1_PIN_LOGIN_SARI, [k]: undefined }).success,
      ).toBe(false);
    expect(
      PinLoginResponseSchema.safeParse({ ...E1_PIN_LOGIN_SARI, refreshToken: 'pendek' }).success,
    ).toBe(false);
    expect(
      PinLoginResponseSchema.safeParse({ ...E1_PIN_LOGIN_SARI, refreshExpiresAt: 'besok' }).success,
    ).toBe(false);
    expect(
      RefreshResponseSchema.safeParse({ ...E1_REFRESH_SARI, refreshExpiresAt: 'besok' }).success,
    ).toBe(false);
  });
});

describe('PERMISSION (CORE_IAM-002)', () => {
  it('setiap kode izin berbentuk <prefiks>.<aksi> dan unik', () => {
    const codes = Object.values(PERMISSION);
    for (const c of codes) expect(PermissionCodeSchema.safeParse(c).success).toBe(true);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('roles:sync: argumen strict (kode tenant dinormalkan, note wajib), hasil sesuai skema', () => {
    expect(SyncRolesArgsSchema.parse({ tenantCode: ' kopc ', note: 'rilis' })).toEqual({
      tenantCode: 'KOPC',
      note: 'rilis',
    });
    expect(SyncRolesArgsSchema.safeParse({ tenantCode: 'KOPC' }).success).toBe(false);
    expect(
      SyncRolesArgsSchema.safeParse({ tenantCode: 'KOPC', note: 'x', tenantId: 'y' }).success,
    ).toBe(false);
    for (const note of [
      `rilis${String.fromCharCode(0x00)}1`,
      `${String.fromCharCode(0x1b)}@rilis`,
      'rilis\nbaris2',
      'rilis\t1',
    ])
      expect([note, SyncRolesArgsSchema.safeParse({ tenantCode: 'KOPC', note }).success]).toEqual([
        note,
        false,
      ]);
    const ok = { ok: true, added: [{ role: 'owner', permission: PERMISSION.iamPinUnlock }] };
    expect(SyncRolesResultSchema.parse(ok)).toEqual(ok);
    expect(
      SyncRolesResultSchema.safeParse({ ok: true, added: [{ role: 'admin', permission: 'iam.x' }] })
        .success,
    ).toBe(false);
  });

  it('menolak kode tanpa prefiks, huruf besar, atau segmen kosong', () => {
    for (const bad of ['pos', 'Pos.order', 'pos..x', '.pos.x', 'pos.x.', 'pos.x-y'])
      expect(PermissionCodeSchema.safeParse(bad).success).toBe(false);
  });
});

describe('status & buka kunci PIN (CORE_IAM-002)', () => {
  const base = E1_STAFF.A_SNP;
  const withStaff = (extra: object) => ({
    ...base,
    staff: [{ id: E1_IDS.user.Sari, displayName: 'Sari', ...extra }],
  });

  it('GET /pos/staff: pinStatus wajib (normal/locked/blocked), lockedUntil opsional ISO', () => {
    for (const pinStatus of ['normal', 'blocked'])
      expect(StaffListResponseSchema.safeParse(withStaff({ pinStatus })).success).toBe(true);
    const locked = withStaff({ pinStatus: 'locked', lockedUntil: '2026-12-02T01:15:00Z' });
    expect(StaffListResponseSchema.parse(locked)).toEqual(locked);
    for (const bad of [{}, { pinStatus: 'frozen' }, { pinStatus: 'locked', lockedUntil: 'nanti' }])
      expect(StaffListResponseSchema.safeParse(withStaff(bad)).success).toBe(false);
  });

  it('pin-unlock: body strict, alasan 3–200 (dipangkas), respons pinStatus normal', () => {
    expect(PinUnlockRequestSchema.parse({ reason: '  lupa PIN  ' })).toEqual({
      reason: 'lupa PIN',
    });
    for (const bad of [
      {},
      { reason: 'ab' },
      { reason: '   ab  ' },
      { reason: 'x'.repeat(201) },
      { reason: 'lupa PIN', userId: E1_IDS.user.Sari },
      { reason: `lupa${String.fromCharCode(0x00)}PIN` },
      { reason: `${String.fromCharCode(0x1b)}@lupa PIN` },
      { reason: `lupa${String.fromCharCode(0x1d)}V\x01` },
      { reason: `lupa${String.fromCharCode(0x7f)}PIN` },
      { reason: 'lupa\tPIN' },
      { reason: 'lupa\nPIN' },
      { reason: 'lupa\rPIN' },
      { reason: 'lupa\u0085PIN' },
      { reason: 'lupa\u009b31mPIN' },
      { reason: 'lupa\u2028PIN' },
      { reason: 'lupa\u2029PIN' },
    ])
      expect(PinUnlockRequestSchema.safeParse(bad).success).toBe(false);
    const ok = { userId: E1_IDS.user.Sari, pinStatus: 'normal' };
    expect(PinUnlockResponseSchema.parse(ok)).toEqual(ok);
    expect(PinUnlockResponseSchema.safeParse({ ...ok, pinStatus: 'blocked' }).success).toBe(false);
  });

  it('QA-I002-01: userId path/body dinormalisasi huruf kecil; params strict, bukan UUID ditolak', () => {
    const upper = E1_IDS.user.Sari.toUpperCase();
    expect(upper).not.toBe(E1_IDS.user.Sari);
    expect(PinUnlockParamsSchema.parse({ userId: upper })).toEqual({ userId: E1_IDS.user.Sari });
    expect(PinLoginRequestSchema.parse({ userId: upper, pin: '111111' }).userId).toBe(
      E1_IDS.user.Sari,
    );
    for (const bad of [{ userId: 'bukan-uuid' }, { userId: upper, tenantId: E1_IDS.tenant.A }])
      expect(PinUnlockParamsSchema.safeParse(bad).success).toBe(false);
  });
});
