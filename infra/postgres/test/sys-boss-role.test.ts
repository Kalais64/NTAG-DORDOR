// Pemeriksaan statis role sys_boss (ADR-001 Amandemen 1) di init/10-roles.sh. Perilaku nyata:
// sys-boss-role.int.test.ts.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const read = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const script = read('../init/10-roles.sh');

describe('init/10-roles.sh — sys_boss', () => {
  it('dibuat bila belum ada lalu ditegaskan LOGIN tanpa hak berlebih', () => {
    expect(script).toMatch(/ARRAY\[[^\]]*'sys_boss'[^\]]*\]/);
    const stmt = /ALTER ROLE sys_boss\s+LOGIN[^;]+;/.exec(script)?.[0] ?? '';
    for (const attr of [
      'NOSUPERUSER',
      'NOCREATEDB',
      'NOCREATEROLE',
      'NOREPLICATION',
      'NOBYPASSRLS',
    ]) {
      expect(stmt).toMatch(new RegExp(`\\b${attr}\\b`));
    }
    expect(stmt).toMatch(/PASSWORD :'boss_pw'/);
  });

  it('hanya migrator anggota, INHERIT FALSE + SET TRUE; tidak pernah pemilik database', () => {
    expect(script).toMatch(/GRANT sys_boss TO migrator WITH INHERIT FALSE, SET TRUE;/);
    expect(script).not.toMatch(/GRANT\s+sys_boss\s+TO\s+(?!migrator\b)/i);
    expect(script).not.toMatch(/OWNER TO sys_boss\b/);
    expect(script).not.toMatch(/GRANT\s+(CREATE|ALL)[^;]*sys_boss/i);
  });

  it('password wajib dari env di skrip, compose lokal/server, dan local-pg', () => {
    expect(script).toMatch(/DB_SYS_BOSS_PASSWORD:\?/);
    expect(read('../../../docker-compose.yml')).toMatch(
      /DB_SYS_BOSS_PASSWORD: \$\{DB_SYS_BOSS_PASSWORD:\?/,
    );
    expect(read('../../home-server/compose.yml')).toMatch(
      /DB_SYS_BOSS_PASSWORD: \$\{DB_SYS_BOSS_PASSWORD:\?/,
    );
    expect(read('../../local-pg/local-pg.sh')).toMatch(/SYS_BOSS_DATABASE_URL=\$\(url sys_boss /);
  });
});
