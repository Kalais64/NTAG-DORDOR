// CORE_IAM-008 AC4 balapan: reset operator (kunci family backoffice tenant terurut `family_id` → baris akun → cabut) bersamaan
// dengan refresh sesi backoffice akun itu (2 family) dan dengan ganti sandi sukarela (family → baris akun, CORE_IAM-006).
// Tanpa deadlock/timeout; refresh yang kalah → 401; tidak ada family backoffice akun itu di KOPC yang masih `active`.
// Login: urutan kunci global baris akun → grant (lookup, record, reset); challenge yang terbit sebelum reset mati.
import { BackofficeSessionSchema } from '@seduhin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { phrase, startPwHarness } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';
import {
  OWNER,
  kopc,
  knownPassword,
  reset,
  setResetLimit,
  tempOf,
} from './reset-password-support.js';

const ROUNDS = 20;
let x: PwHarness;
let t: { tenantId: string; userId: string };

beforeAll(async () => {
  x = await startPwHarness();
  t = await kopc(x);
  await setResetLimit(x, 50);
});
afterAll(async () => {
  await x.stop();
});

/** Family backoffice Owner di KOPC yang masih punya baris `active`. */
async function activeFamilies(): Promise<string[]> {
  const { rows } = await x.admin.query<{ f: string }>(
    `select distinct family_id::text as f from iam.auth_session
      where tenant_id = $1 and user_id = $2 and kind = 'backoffice' and status = 'active'`,
    [t.tenantId, t.userId],
  );
  return rows.map((r) => r.f);
}
/** Refresh yang menang (200) → token hasil rotasinya dicoba lagi; yang kalah sudah 401. */
async function refreshAfterWin(r: { statusCode: number; json(): unknown }): Promise<number> {
  if (r.statusCode !== 200) return r.statusCode;
  return (await x.refresh(BackofficeSessionSchema.parse(r.json()).refreshToken)).statusCode;
}
/** Menunggu `n` koneksi `app` tertahan pada kunci jenis `event` (`advisory` = kunci family, `transactionid` = baris). */
async function waitEvent(event: string, n: number): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const { rows } = await x.admin.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and usename = 'app' and wait_event_type = 'Lock'
          and wait_event = $1`,
      [event],
    );
    if ((rows[0]?.n ?? 0) >= n) return;
    if (Date.now() - t0 > 10_000)
      throw new Error(`hanya ${String(rows[0]?.n)} tertahan di ${event}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
const LookupSchema = z.object({ ok: z.literal(true), challengeId: z.uuid() });

/** Panggilan fungsi `sys_fn` lewat koneksi `app` baru (autocommit, tanpa konteks tenant). */
async function appCall(text: string, params: unknown[]): Promise<unknown> {
  const c = await x.h.db.connect('app');
  try {
    return (await c.query<{ r: unknown }>(text, params)).rows[0]?.r;
  } finally {
    await c.end();
  }
}
/** Transaksi admin yang memegang kunci baris akun (`FOR UPDATE`) sampai `release()`. */
async function holdAccount(): Promise<() => Promise<void>> {
  const c = await x.h.db.connect('admin');
  await c.query('begin');
  await c.query('select id from platform.account where email = $1 for update', [OWNER]);
  return async () => {
    await c.query('commit');
    await c.end();
  };
}

describe('cli.reset-password.revoke-race (AC4)', () => {
  it(`reset ‖ refresh F1 & F2 paralel (${String(ROUNDS)}×): tanpa deadlock, refresh kalah 401, tanpa sesi active`, async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const pw = await knownPassword(x, OWNER);
      const f1 = await x.session(OWNER, pw);
      const f2 = await x.session(OWNER, pw);
      const [run, r1, r2] = await Promise.all([
        reset(x, 'KOPC', OWNER),
        x.refresh(f1.refreshToken),
        x.refresh(f2.refreshToken),
      ]);
      tempOf(run);
      for (const r of [r1, r2]) {
        expect([200, 401]).toContain(r.statusCode);
        expect(await refreshAfterWin(r)).toBe(401);
      }
      expect(await activeFamilies()).toEqual([]);
    }
  });

  it(`reset memegang semua family lalu tertahan di baris akun → refresh F2 menunggu kunci F2 → 401 (${String(ROUNDS / 4)}×)`, async () => {
    for (let i = 0; i < ROUNDS / 4; i++) {
      const pw = await knownPassword(x, OWNER);
      await x.session(OWNER, pw);
      const f2 = await x.session(OWNER, pw);
      const release = await holdAccount();
      let run;
      let rot;
      try {
        run = reset(x, 'KOPC', OWNER);
        await waitEvent('transactionid', 1); // family terkunci, UPDATE akun tertahan
        rot = x.refresh(f2.refreshToken);
        await waitEvent('advisory', 1); // refresh tertahan di kunci F2 milik reset
      } finally {
        await release();
      }
      const [r, rr] = await Promise.all([run, rot]);
      tempOf(r);
      expect(rr.statusCode).toBe(401);
      expect(await activeFamilies()).toEqual([]);
    }
  });

  it(`reset ‖ ganti sandi sukarela (${String(ROUNDS / 2)}×): tanpa deadlock, tanpa sesi active`, async () => {
    for (let i = 0; i < ROUNDS / 2; i++) {
      const pw = await knownPassword(x, OWNER);
      const f1 = await x.session(OWNER, pw);
      await x.session(OWNER, pw);
      const [run, chg] = await Promise.all([
        reset(x, 'KOPC', OWNER),
        x.change({ currentPassword: pw, newPassword: phrase() }, `Bearer ${f1.accessToken}`),
      ]);
      expect([run.exit, run.stderr]).toEqual([0, '']);
      expect([200, 401]).toContain(chg.statusCode);
      expect(await activeFamilies()).toEqual([]);
    }
  });

  it('challenge yang terbit tepat sebelum reset mengunci akun ikut dikonsumsi → record dengan sandi lama ditolak', async () => {
    // Celah yang ditutup: konsumsi grant SEBELUM kunci baris akun melewatkan challenge yang commit di antaranya.
    await knownPassword(x, OWNER);
    const release = await holdAccount();
    const look = appCall('select platform.account_login_lookup($1) as r', [OWNER]);
    let run: ReturnType<typeof reset> | undefined;
    try {
      await waitEvent('transactionid', 1); // lookup tertahan di baris akun (antrean pertama)
      run = reset(x, 'KOPC', OWNER);
      await waitEvent('tuple', 1); // reset mengantre di belakang lookup
    } finally {
      await release();
    }
    const challenge = LookupSchema.parse(await look).challengeId; // terbit dengan hash lama, sebelum reset
    tempOf(await run);
    expect(
      await appCall('select platform.account_login_record($1, true) as r', [challenge]),
    ).toEqual({ ok: false, reason: 'bad_challenge' });
  });

  it('reset ‖ account_login_record yang sedang berjalan (kunci akun → grant) → tanpa deadlock', async () => {
    await knownPassword(x, OWNER);
    const challenge = LookupSchema.parse(
      await appCall('select platform.account_login_lookup($1) as r', [OWNER]),
    ).challengeId;
    // record mengunci baris akun lalu tertahan di grant (dipegang admin); reset menunggu baris akun di belakangnya.
    const c = await x.h.db.connect('admin');
    await c.query('begin');
    await c.query('select id from platform.account_login_grant where id = $1 for update', [
      challenge,
    ]);
    const rec = appCall('select platform.account_login_record($1, true) as r', [challenge]);
    let run: ReturnType<typeof reset> | undefined;
    try {
      await waitEvent('transactionid', 1);
      run = reset(x, 'KOPC', OWNER);
      await waitEvent('transactionid', 2);
    } finally {
      await c.query('commit');
      await c.end();
    }
    expect(await rec).toMatchObject({ ok: true }); // login selesai lebih dulu (versi lama)
    tempOf(await run);
  });
});
