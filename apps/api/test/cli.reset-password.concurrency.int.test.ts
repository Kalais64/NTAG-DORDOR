// CORE_IAM-008 AC4: dua reset paralel untuk akun yang sama berurutan (kunci `platform-cli`), `token_version` +2, hanya sandi
// sementara terakhir berlaku; rate-limit per tenant konteks (`cli.password_reset_max_per_hour`), penolakan RATE_LIMITED
// tidak ikut dihitung, tenant lain tidak terpengaruh. Postgres asli, koneksi paralel nyata.
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { verifyArgon2id } from '../src/platform/crypto/argon2id.js';
import { accountRow, code, startPwHarness } from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';
import {
  OWNER,
  kopc,
  reset,
  resetAudits,
  setResetLimit,
  tempOf,
} from './reset-password-support.js';

const I = E1_IDS;
let x: PwHarness;
let t: { tenantId: string; userId: string };

beforeAll(async () => {
  x = await startPwHarness();
  t = await kopc(x);
});
afterAll(async () => {
  await x.stop();
});

describe('cli.reset-password.concurrency (AC4)', () => {
  it('dua reset paralel akun yang sama → keduanya ok berurutan, versi +2, hanya sandi terakhir berlaku', async () => {
    const before = await accountRow(x, OWNER);
    const runs = await Promise.all([reset(x, 'KOPC', OWNER), reset(x, 'KOPC', OWNER)]);
    const temps = runs.map(tempOf);
    const after = await accountRow(x, OWNER);
    expect(after.ver).toBe(before.ver + 2);
    const valid = await Promise.all(temps.map((p) => verifyArgon2id(after.hash, p)));
    expect(valid.filter(Boolean)).toHaveLength(1);
    const [winner, loser] = valid[0] ? [temps[0], temps[1]] : [temps[1], temps[0]];
    expect(code(await x.login(OWNER, loser))).toEqual([401, 'LOGIN_FAILED']);
    await x.ticket(OWNER, winner); // 403 PASSWORD_CHANGE_REQUIRED
    // occurred_at = awal transaksi (bukan urutan commit), jadi dibandingkan sebagai himpunan.
    const versions = (await resetAudits(x, t.tenantId)).map((a) => Number(a.after.tokenVersion));
    expect(versions.sort((a, b) => a - b)).toEqual([before.ver + 1, before.ver + 2]);
  });
});

describe('cli.reset-password.rate-limit (AC4)', () => {
  it('batas 2/jam: reset ke-3 di KOPC → RATE_LIMITED teraudit; tenant A (0 audit) tetap ok; penolakan tidak dihitung', async () => {
    // Tenant KOPC sudah punya 2 audit ok (test di atas); setelan non-default 2.
    await setResetLimit(x, 2);
    const ownerA = 'owner-a@kota.id';
    await x.account(ownerA, [[I.tenant.A, I.user.Rina]]);
    try {
      expect((await resetAudits(x, t.tenantId)).length).toBe(2);
      const [third, inA] = await Promise.all([reset(x, 'KOPC', OWNER), reset(x, 'KOTA', ownerA)]);
      expect([third.exit, third.result]).toEqual([1, { ok: false, code: 'RATE_LIMITED' }]);
      expect(inA.exit).toBe(0);
      expect((await resetAudits(x, t.tenantId)).at(-1)).toMatchObject({
        result: 'rejected',
        actor_label: 'platform-cli',
        entity_id: '00000000-0000-0000-0000-000000000000',
        after: { rejectCode: 'RATE_LIMITED' },
      });

      // RATE_LIMITED tidak memperpanjang blokir: batas 3 → hitungan = 2 ok (penolakan tidak dihitung) → lolos;
      // bila penolakan ikut dihitung, hitungan = 3 dan perintah ini ditolak. Sesudahnya 3 ok ≥ 3 → RATE_LIMITED.
      await setResetLimit(x, 3);
      expect((await reset(x, 'KOPC', OWNER)).exit).toBe(0);
      expect((await reset(x, 'KOPC', OWNER)).result).toEqual({ ok: false, code: 'RATE_LIMITED' });

      // Nilai di luar rentang 1–50 → default 10.
      await setResetLimit(x, 0);
      expect((await reset(x, 'KOPC', OWNER)).exit).toBe(0);
    } finally {
      await setResetLimit(x, 10);
    }
  });
});
