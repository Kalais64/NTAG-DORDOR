import { describe, expect, it, vi } from 'vitest';

import { runCli } from './cli.js';
import type { Db, TenantDb } from './platform/tenancy/index.js';

function fakeDb() {
  const withTenant = vi.fn();
  const execute = vi.fn();
  const db = { tenantDb: { withTenant } as unknown as TenantDb, db: { execute } as unknown as Db };
  return { db, withTenant, execute };
}
const ok = ['--code', 'KOPC', '--name', 'Kopi', '--owner-email', 'a@b.id', '--owner-name', 'C'];

describe('cli provision:tenant (argumen)', () => {
  it.each([
    ['perintah tidak dikenal', ['hapus:tenant']],
    [
      'opsi tidak dikenal (mis. --tenant-id)',
      ['provision:tenant', ...ok, '--note', 'n', '--tenant-id', 'x'],
    ],
    ['--note tidak ada', ['provision:tenant', ...ok]],
    [
      '--owner-name kosong',
      ['provision:tenant', ...ok.slice(0, 6), '--owner-name', ' ', '--note', 'n'],
    ],
  ])('%s → exit 2 tanpa menyentuh DB', async (_n, argv) => {
    const { db, withTenant } = fakeDb();
    const err: string[] = [];
    const exit = await runCli(argv, db, { out: vi.fn(), err: (l) => err.push(l) });
    expect(exit).toBe(2);
    expect(err.join('\n')).toContain('pemakaian');
    expect(withTenant).not.toHaveBeenCalled();
  });

  it('galat teknis → exit 3, pesan tanpa parameter query', async () => {
    const { db, withTenant } = fakeDb();
    const cause = new Error('koneksi putus');
    withTenant.mockRejectedValue(
      new Error('Failed query: select ...\nparams: $argon2id$rahasia', { cause }),
    );
    const err: string[] = [];
    const exit = await runCli(['provision:tenant', ...ok, '--note', 'n'], db, {
      out: vi.fn(),
      err: (l) => err.push(l),
    });
    expect(exit).toBe(3);
    expect(err.join('\n')).toContain('koneksi putus');
    expect(err.join('\n')).not.toContain('argon2id');
  });
});

const outlet = ['--tenant-code', 'KOPC', '--code', 'SNP', '--name', 'Kopi C Senopati'];

describe('cli outlet:create (argumen, CORE_IAM-004 AC2)', () => {
  it.each([
    ['--note tidak ada', outlet],
    ['--note kosong', [...outlet, '--note', '  ']],
    [
      'kode outlet berangka',
      [...outlet.slice(0, 2), '--code', 'snp1', '--name', 'K', '--note', 'n'],
    ],
    ['zona waktu di luar WIB/WITA/WIT', [...outlet, '--timezone', 'Asia/Tokyo', '--note', 'n']],
    ['jam tutup hari 13:00', [...outlet, '--day-cutoff', '13:00', '--note', 'n']],
    ['--tenant-id (konteks dari argumen)', [...outlet, '--note', 'n', '--tenant-id', 'x']],
    ['--tenant-code tidak ada', [...outlet.slice(2), '--note', 'n']],
  ])('%s → exit 2 tanpa resolver maupun transaksi', async (_n, args) => {
    const { db, withTenant, execute } = fakeDb();
    const err: string[] = [];
    const exit = await runCli(['outlet:create', ...args], db, {
      out: vi.fn(),
      err: (l) => err.push(l),
    });
    expect(exit).toBe(2);
    expect(err.join('\n')).toContain('outlet:create');
    expect(execute).not.toHaveBeenCalled();
    expect(withTenant).not.toHaveBeenCalled();
  });

  it('resolver ditolak (NOT_FOUND) → exit 1 tanpa membuka transaksi', async () => {
    const { db, withTenant, execute } = fakeDb();
    execute.mockResolvedValue({ rows: [{ r: { ok: false, code: 'NOT_FOUND' } }] });
    const out: string[] = [];
    const exit = await runCli(['outlet:create', ...outlet, '--note', 'n'], db, {
      out: (l) => out.push(l),
      err: vi.fn(),
    });
    expect(exit).toBe(1);
    expect(JSON.parse(out[0] ?? '')).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(withTenant).not.toHaveBeenCalled();
  });
});

const reset = ['account:reset-password', '--tenant-code', 'KOPC', '--email', 'baru@contoh.id'];

describe('cli account:reset-password (argumen, CORE_IAM-008 AC2)', () => {
  it.each([
    ['--note kosong', [...reset, '--note', '']],
    ['--note spasi', [...reset, '--note', '   ']],
    ['--note tidak ada', reset],
    ['email tidak valid', [...reset.slice(0, 3), '--email', 'bukan-email', '--note', 'n']],
    ['--multi-tenant-ack bernilai', [...reset, '--note', 'n', '--multi-tenant-ack=ya']],
    ['--tenant-id (konteks dari argumen)', [...reset, '--note', 'n', '--tenant-id', 'x']],
    [
      'kode tenant berbentuk salah',
      ['account:reset-password', '--tenant-code', 'KO-PC', '--email', 'a@b.id', '--note', 'n'],
    ],
  ])('%s → exit 2 tanpa resolver maupun transaksi', async (_n, argv) => {
    const { db, withTenant, execute } = fakeDb();
    const err: string[] = [];
    const exit = await runCli(argv, db, { out: vi.fn(), err: (l) => err.push(l) });
    expect(exit).toBe(2);
    expect(err.join('\n')).toContain('account:reset-password');
    expect(execute).not.toHaveBeenCalled();
    expect(withTenant).not.toHaveBeenCalled();
  });

  it('resolver ditolak (NOT_FOUND) → exit 1 tanpa membuka transaksi', async () => {
    const { db, withTenant, execute } = fakeDb();
    execute.mockResolvedValue({ rows: [{ r: { ok: false, code: 'NOT_FOUND' } }] });
    const out: string[] = [];
    const exit = await runCli([...reset, '--note', 'n'], db, {
      out: (l) => out.push(l),
      err: vi.fn(),
    });
    expect(exit).toBe(1);
    expect(JSON.parse(out[0] ?? '')).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(withTenant).not.toHaveBeenCalled();
  });
});
