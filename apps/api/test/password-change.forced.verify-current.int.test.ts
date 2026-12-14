// CORE_IAM-006 · QA-I006-02: mode wajib memverifikasi `currentPassword` terhadap hash tersimpan (fungsi sys_fn
// `account_forced_password_hash`). Salah → 401 `UNAUTHENTICATED` seragam tanpa tiket pengganti, tiket asal hangus, hitungan
// gagal/kunci tidak naik; sandi sementara tidak bisa dipertahankan lewat `currentPassword` palsu. Postgres asli role app + RLS.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  accountRow,
  audits,
  code,
  details,
  phrase,
  provision,
  startPwHarness,
} from './password-change-support.js';
import type { PwHarness } from './password-change-support.js';

let x: PwHarness;

beforeAll(async () => {
  x = await startPwHarness();
});
afterAll(async () => {
  await x.stop();
});

/** Kolom kunci akun + jumlah grant tiket yang masih bisa dipakai (belum dikonsumsi). */
async function lockState(email: string) {
  const { rows } = await x.admin.query<{ failed: number; locked: boolean; open: number }>(
    `select a.failed_login_count as failed, a.login_locked_until is not null as locked,
            (select count(*)::int from platform.account_login_grant g
              where g.account_id = a.id and g.consumed_at is null) as open
       from platform.account a where a.email = $1`,
    [email],
  );
  return rows[0];
}

describe('password-change.forced.verify-current (QA-I006-02)', () => {
  it('currentPassword salah → 401 seragam tanpa tiket pengganti, tiket hangus, hitungan gagal tidak naik', async () => {
    const email = 'owner@kopv.id';
    const { temp } = await provision(x, 'KOPV', email, 'Kop Verif');
    const before = await accountRow(x, email);
    const t0 = await x.ticket(email, temp);
    const lock0 = await lockState(email);

    const bad = await x.change({
      changeTicket: t0,
      currentPassword: `${temp}-salah`,
      newPassword: phrase(),
    });
    expect(code(bad)).toEqual([401, 'UNAUTHENTICATED']);
    expect(details(bad)).toEqual({});
    // Bentuk respons identik dengan tiket tidak sah (tiket asal sudah hangus → dipakai ulang dengan sandi benar).
    const reuse = await x.change({
      changeTicket: t0,
      currentPassword: temp,
      newPassword: phrase(),
    });
    expect(reuse.statusCode).toBe(401);
    expect(bad.json()).toEqual(reuse.json());
    expect(await lockState(email)).toEqual({ ...lock0, open: 0 });
    const after = await accountRow(x, email);
    expect({ must: after.must, ver: after.ver, hash: after.hash }).toEqual({
      must: true,
      ver: before.ver,
      hash: before.hash,
    });
    expect(await audits(x, after.id)).toEqual([]);

    // Berulang kali salah (melewati batas kunci 5) tetap tidak menaikkan hitungan/kunci; sandi sementara tetap jalan.
    for (let i = 0; i < 6; i++) {
      const t = await x.ticket(email, temp);
      const r = await x.change({
        changeTicket: t,
        currentPassword: `x${String(i)}`,
        newPassword: phrase(),
      });
      expect(r.statusCode).toBe(401);
    }
    expect(await lockState(email)).toEqual({ ...lock0, open: 0 });
    const t1 = await x.ticket(email, temp);
    const ok = await x.change({ changeTicket: t1, currentPassword: temp, newPassword: phrase() });
    expect(ok.statusCode).toBe(200);
    expect((await accountRow(x, email)).must).toBe(false);
  });

  it('newPassword = sandi sementara dengan currentPassword decoy → 401; dengan sandi benar → 422 same_as_current', async () => {
    const email = 'owner@kopw.id';
    const { temp } = await provision(x, 'KOPW', email, 'Kop Decoy');
    const before = await accountRow(x, email);
    const t0 = await x.ticket(email, temp);
    const decoy = await x.change({
      changeTicket: t0,
      currentPassword: 'decoy-bukan-sandi-sementara',
      newPassword: temp,
    });
    expect(code(decoy)).toEqual([401, 'UNAUTHENTICATED']);
    expect(details(decoy).changeTicket).toBeUndefined();
    const mid = await accountRow(x, email);
    expect({ must: mid.must, ver: mid.ver, hash: mid.hash }).toEqual({
      must: true,
      ver: before.ver,
      hash: before.hash,
    });

    // Jalur sah: current benar + new = sandi sementara → `same_as_current` (kini berbasis hash terverifikasi).
    const t1 = await x.ticket(email, temp);
    const same = await x.change({ changeTicket: t1, currentPassword: temp, newPassword: temp });
    expect(code(same)).toEqual([422, 'PASSWORD_POLICY']);
    expect(details(same).reasons).toEqual(['same_as_current']);
    expect(details(same).changeTicket).toEqual(expect.any(String));
    expect((await x.login(email, temp)).statusCode).toBe(403); // sandi sementara masih wajib diganti
  });
});
