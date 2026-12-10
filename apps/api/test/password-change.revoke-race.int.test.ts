// CORE_IAM-006 AC2 balapan: ganti sandi sukarela (kunci SEMUA family backoffice user terurut `family_id`) bersamaan
// dengan refresh family lain (kunci satu family). Tanpa deadlock/timeout; refresh yang kalah → 401; selain sesi baru
// tidak ada family user di tenant itu yang masih `active`. Postgres asli, koneksi paralel nyata.
import { BackofficeLoginResponseSchema, BackofficeSessionSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hashArgon2id } from '../src/platform/crypto/argon2id.js';
import { phrase, sha, startPwHarness } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';

const I = E1_IDS;
const ROUNDS = 20;
const EMAIL = 'balap-sandi@kota.id';
let x: PwHarness;
let accountId = '';
let pw = phrase();

async function session() {
  const s = await x.session(EMAIL, pw);
  return { ...s, bearer: `Bearer ${s.accessToken}` };
}
async function familyOf(refreshToken: string): Promise<string> {
  const { rows } = await x.admin.query<{ f: string }>(
    'select family_id as f from iam.auth_session where refresh_token_hash = $1',
    [sha(refreshToken)],
  );
  return rows[0]?.f ?? '';
}
/** Family backoffice user di A yang masih punya baris `active`. */
async function activeFamilies(): Promise<string[]> {
  const { rows } = await x.admin.query<{ f: string }>(
    `select distinct family_id::text as f from iam.auth_session
      where tenant_id = $1 and user_id = $2 and kind = 'backoffice' and status = 'active'`,
    [I.tenant.A, I.user.Rina],
  );
  return rows.map((r) => r.f);
}
/** Transaksi admin yang memegang kunci family sampai `release()`. */
async function holdFamily(family: string): Promise<() => Promise<void>> {
  const c = await x.h.db.connect('admin');
  await c.query('begin');
  await c.query('select iam.auth_session_family_lock($1::uuid, $2::uuid)', [I.tenant.A, family]);
  return async () => {
    await c.query('commit');
    await c.end();
  };
}
async function waitBlocked(n: number): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const { rows } = await x.admin.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and usename = 'app' and wait_event_type = 'Lock'`,
    );
    if ((rows[0]?.n ?? 0) >= n) return;
    if (Date.now() - t0 > 10_000) throw new Error(`hanya ${String(rows[0]?.n)} request tertahan`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
/** Ganti sandi lewat sesi F1; `pw` ikut diperbarui bila sukses. */
async function change(bearer: string) {
  const next = phrase();
  const res = await x.change({ currentPassword: pw, newPassword: next }, bearer);
  if (res.statusCode === 200) pw = next;
  return res;
}
/** Refresh yang menang (200) → token hasil rotasinya dicoba lagi; yang kalah sudah 401. */
async function refreshAfterWin(r: { statusCode: number; json(): unknown }): Promise<number> {
  if (r.statusCode !== 200) return r.statusCode;
  return (await x.refresh(BackofficeSessionSchema.parse(r.json()).refreshToken)).statusCode;
}
function expectOnlyNewSession(res: { statusCode: number; json(): unknown }) {
  expect(res.statusCode).toBe(200);
  const body = BackofficeLoginResponseSchema.parse(res.json());
  if (body.next !== 'session') throw new Error('bukan sesi');
  return body;
}

beforeAll(async () => {
  x = await startPwHarness();
  accountId = await x.account(EMAIL, [[I.tenant.A, I.user.Rina]]);
  await x.admin.query('update platform.account set password_hash = $2 where id = $1', [
    accountId,
    await hashArgon2id(pw),
  ]);
});
afterAll(async () => {
  await x.stop();
});

describe('password-change.revoke-race (AC2)', () => {
  it(`ganti sandi ‖ refresh F2 paralel (${String(ROUNDS)}×): tanpa deadlock, yang kalah 401, hanya sesi baru active`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const f1 = await session();
      const f2 = await session();
      const [c, r] = await Promise.all([change(f1.bearer), x.refresh(f2.refreshToken)]);
      const body = expectOnlyNewSession(c);
      expect([200, 401]).toContain(r.statusCode);
      expect(await refreshAfterWin(r)).toBe(401);
      expect(await activeFamilies()).toEqual([await familyOf(body.refreshToken)]);
    }
  });

  it(`refresh F2 memegang kunci lebih dulu → baris rotasi terlihat ganti sandi dan ikut dicabut (${String(ROUNDS / 4)}×)`, async () => {
    for (let i = 0; i < ROUNDS / 4; i++) {
      const f1 = await session();
      const f2 = await session();
      const release = await holdFamily(await familyOf(f2.refreshToken));
      let rot;
      let chg;
      try {
        rot = x.refresh(f2.refreshToken); // tertahan di kunci F2
        await waitBlocked(1);
        chg = change(f1.bearer); // memegang F1 (bila terurut lebih dulu), tertahan di F2 di belakang refresh
        await waitBlocked(2);
      } finally {
        await release();
      }
      const [r, c] = await Promise.all([rot, chg]);
      const body = expectOnlyNewSession(c);
      // Rotasi commit lebih dulu; 401 hanya bila baca status akun sesudah commit refresh sudah melihat sandi baru.
      expect([200, 401]).toContain(r.statusCode);
      expect(await refreshAfterWin(r)).toBe(401);
      expect(await activeFamilies()).toEqual([await familyOf(body.refreshToken)]);
    }
  });
});
