import { describe, expect, it, vi } from 'vitest';

import { runCli } from './cli.js';
import type { TenantDb } from './platform/tenancy/index.js';

function fakeDb() {
  const withTenant = vi.fn();
  return { db: { withTenant } as unknown as TenantDb, withTenant };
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
