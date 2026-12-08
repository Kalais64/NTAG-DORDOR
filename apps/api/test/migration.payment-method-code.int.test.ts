// CORE_POS-004 AC5 (migration.payment-method-code): migrasi 0021 di DB berisi metode bayar lama tanpa `code` →
// backfill `code = kind`, `kind` ganda di satu outlet → `edc`, `edc_2` (urut created_at, id); NOT NULL, unik
// (tenant, outlet, code), CHECK pola kode; policy backfill sementara sudah dihapus.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startTestDatabase } from '@seduhin/infra-postgres/testing';
import type { TestDatabase } from '@seduhin/infra-postgres/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runMigrations } from '../src/platform/db/migrate.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { sqlState, testPool } from './support.js';

const DRIZZLE = fileURLToPath(new URL('../drizzle', import.meta.url));
const LAST_BEFORE = 20; // 0020: migrasi terakhir sebelum CORE_POS-004

function migrationsUpTo(last: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'mig-'));
  cpSync(DRIZZLE, dir, { recursive: true });
  const file = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(file, 'utf8')) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((e) => e.idx <= last);
  writeFileSync(file, JSON.stringify(journal));
  return dir;
}

let db: TestDatabase;
let admin: pg.Client;
const T = uuidv7();
const X = uuidv7();
const Y = uuidv7();

const method = (outlet: string, kind: string, minutesAgo: number) =>
  admin.query(
    `insert into pos.outlet_payment_method (id, tenant_id, outlet_id, kind, label, created_at)
     values ($1, $2, $3, $4, $5, now() - make_interval(mins => $6))`,
    [uuidv7(), T, outlet, kind, kind.toUpperCase(), minutesAgo],
  );

beforeAll(async () => {
  db = await startTestDatabase();
  const dir = migrationsUpTo(LAST_BEFORE);
  const mig = testPool(db.url('migrator'), 1);
  try {
    await migrate(drizzle({ client: mig }), { migrationsFolder: dir });
  } finally {
    await mig.end();
    rmSync(dir, { recursive: true, force: true });
  }
  admin = await db.connect('admin');
  await admin.query(`insert into platform.tenant (id, code, name) values ($1, 'LAMA', 'Lama')`, [
    T,
  ]);
  // X: cash + dua EDC (yang lebih tua = `edc`) + QRIS; Y: cash saja (sama dengan seed E1).
  await method(X, 'cash', 30);
  await method(X, 'edc', 10);
  await method(X, 'edc', 20);
  await method(X, 'qris_static', 5);
  await method(Y, 'cash', 1);
  await runMigrations(db.url('migrator'));
});
afterAll(async () => {
  await db.stop();
});

const codes = async (outlet: string) =>
  (
    await admin.query<{ code: string; kind: string; created_at: Date }>(
      `select code, kind, created_at from pos.outlet_payment_method where outlet_id = $1 order by created_at`,
      [outlet],
    )
  ).rows.map((r) => `${r.kind}:${r.code}`);
const insert = (outlet: string, code: string) =>
  admin.query(
    `insert into pos.outlet_payment_method (id, tenant_id, outlet_id, code, kind, label)
     values ($1, $2, $3, $4, 'cash', 'Tunai')`,
    [uuidv7(), T, outlet, code],
  );

describe('migration.payment-method-code (AC5)', () => {
  it('backfill code = kind; kind ganda di satu outlet → sufiks _2 urut created_at', async () => {
    expect(await codes(X)).toEqual([
      'cash:cash',
      'edc:edc',
      'edc:edc_2',
      'qris_static:qris_static',
    ]);
    expect(await codes(Y)).toEqual(['cash:cash']);
  });

  it('NOT NULL + CHECK pola + unik (tenant, outlet, code); policy backfill sudah dihapus', async () => {
    expect(await sqlState(insert(Y, 'Tunai'))).toBe('23514');
    expect(await sqlState(insert(Y, 'x'))).toBe('23514');
    expect(await sqlState(insert(Y, 'cash'))).toBe('23505');
    expect(
      await sqlState(
        admin.query(
          `insert into pos.outlet_payment_method (id, tenant_id, outlet_id, kind, label) values ($1, $2, $3, 'cash', 'T')`,
          [uuidv7(), T, Y],
        ),
      ),
    ).toBe('23502');
    await insert(X, 'cash_2'); // kode lain di outlet sama boleh
    const { rows } = await admin.query(
      `select policyname from pg_policies where policyname like '%backfill_0021'`,
    );
    expect(rows).toEqual([]);
  });
});
