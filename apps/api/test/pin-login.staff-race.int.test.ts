// CORE_IAM-007 (temuan supervisor, TOCTOU login PIN): status & `pin_hash` dibaca di transaksi pertama, argon2id di
// luar transaksi, lalu UPDATE sukses di transaksi kedua. Reset PIN (`PUT /iam/staff/{id}/pin`) atau nonaktifkan staf
// yang commit di antaranya tidak boleh menyisakan sesi `pos_pin` hidup dengan PIN lama / untuk staf nonaktif.
// Postgres asli, role app + RLS, koneksi paralel nyata; interleaving dibekukan dari koneksi admin (kunci baris user):
// putaran genap = reset/nonaktif menunggu lebih dulu (commit sebelum UPDATE login), ganjil = login menunggu lebih dulu.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  I,
  code,
  kasir,
  refreshTokenOf,
  rina,
  sessionStatuses,
  startStaffHarness,
  staffOf,
} from './staff-support.js';
import type { Res, StaffHarness } from './staff-support.js';

const ROUNDS = 20;
const OLD_PIN = '482915';
const NEW_PIN = '730264';

let x: StaffHarness;
beforeAll(async () => {
  x = await startStaffHarness();
});
afterAll(async () => {
  await x.stop();
});

/** Transaksi admin terbuka yang memegang kunci baris user sampai `release()`. */
async function holdUser(id: string): Promise<() => Promise<void>> {
  const c = await x.h.db.connect('admin');
  await c.query('begin');
  await c.query('select 1 from iam."user" where id = $1 for update', [id]);
  return async () => {
    await c.query('commit');
    await c.end();
  };
}
/** Tunggu sampai ≥n backend `app` database ini menunggu kunci. */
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

/** Satu putaran: staf kasir A·SNP ber-PIN lama, lalu login PIN lama ‖ `mutate` dengan urutan tunggu sesuai putaran. */
async function round(i: number, name: string, mutate: (id: string) => Promise<Res>) {
  await x.admin.query('delete from iam.pin_device_throttle');
  const id = staffOf(
    await x.call(rina, 'POST', '/iam/staff', kasir(name, [I.outlet.A_SNP], OLD_PIN)),
  ).id;
  const release = await holdUser(id);
  let first: Promise<Res>;
  let second: Promise<Res>;
  if (i % 2 === 0) {
    first = mutate(id);
    await waitBlocked(1);
    second = x.pinLogin(id, OLD_PIN);
  } else {
    first = x.pinLogin(id, OLD_PIN);
    await waitBlocked(1);
    second = mutate(id);
  }
  await waitBlocked(2);
  await release();
  const [a, b] = await Promise.all([first, second]);
  const [login, change] = i % 2 === 0 ? [b, a] : [a, b];
  return { id, login, change };
}

/** 200 hanya sah bila sesinya sudah dicabut (refresh → 401); selain itu harus 401 INVALID_CREDENTIALS. */
const ALLOWED = [
  ['200, refresh', 401],
  [401, 'INVALID_CREDENTIALS'],
];
async function outcome(login: Res): Promise<unknown[]> {
  return login.statusCode === 200
    ? ['200, refresh', (await x.refresh(refreshTokenOf(login))).statusCode]
    : code(login);
}

describe('login PIN ‖ reset PIN / nonaktifkan (TOCTOU)', () => {
  it(`reset PIN: tidak ada sesi pos_pin hidup dengan PIN lama (${String(ROUNDS)} putaran)`, async () => {
    const outcomes = new Set<number>();
    for (let i = 0; i < ROUNDS; i++) {
      const { id, login, change } = await round(i, `Reset ${String(i)}`, (s) =>
        x.call(rina, 'PUT', `/iam/staff/${s}/pin`, { pin: NEW_PIN }),
      );
      expect(change.statusCode).toBe(204);
      outcomes.add(login.statusCode);
      expect(ALLOWED).toContainEqual(await outcome(login));
      expect(await sessionStatuses(x, id, 'pos_pin')).not.toContain('active');
      expect((await x.pinLogin(id, OLD_PIN)).statusCode).toBe(401);
      expect((await x.pinLogin(id, NEW_PIN)).statusCode).toBe(200);
    }
    // Kedua urutan benar-benar terjadi: reset dulu → 401, login dulu → 200 lalu dicabut.
    expect([...outcomes].sort()).toEqual([200, 401]);
  });

  it(`nonaktifkan: tidak ada sesi hidup untuk staf nonaktif (${String(ROUNDS)} putaran)`, async () => {
    const outcomes = new Set<number>();
    for (let i = 0; i < ROUNDS; i++) {
      const { id, login, change } = await round(i, `Nonaktif ${String(i)}`, (s) =>
        x.call(rina, 'PATCH', `/iam/staff/${s}`, { status: 'disabled' }),
      );
      expect(change.statusCode).toBe(200);
      outcomes.add(login.statusCode);
      expect(ALLOWED).toContainEqual(await outcome(login));
      expect(await sessionStatuses(x, id)).not.toContain('active');
    }
    expect([...outcomes].sort()).toEqual([200, 401]);
  });
});
