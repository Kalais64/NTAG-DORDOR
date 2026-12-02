// Pemeriksaan statis (tanpa database) atas skrip init role. Bukti perilaku nyata ada di
// roles.int.test.ts (Postgres asli: cluster lokal atau Testcontainers).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const script = readFileSync(fileURLToPath(new URL('../init/10-roles.sh', import.meta.url)), 'utf8');
const compose = readFileSync(
  fileURLToPath(new URL('../../../docker-compose.yml', import.meta.url)),
  'utf8',
);

// Atribut role ditegaskan lewat ALTER ROLE (idempoten) setelah CREATE ROLE polos.
function alterRoleStatement(role: string): string {
  const match = new RegExp(`ALTER ROLE ${role}\\s+(?:NO)?LOGIN[^;]+;`).exec(script);
  if (!match) throw new Error(`ALTER ROLE ${role} ... LOGIN tidak ditemukan di init/10-roles.sh`);
  return match[0];
}

describe('init/10-roles.sh', () => {
  it.each(['migrator', 'app', 'sys_relay', 'sys_fn'])('role %s dibuat bila belum ada', (role) => {
    expect(script).toMatch(new RegExp(`ARRAY\\[[^\\]]*'${role}'[^\\]]*\\]`));
    expect(script).toMatch(/format\('CREATE ROLE %I', r\)/);
  });

  it.each(['migrator', 'app', 'sys_relay', 'sys_fn'])(
    'role %s ditegaskan NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE',
    (role) => {
      const stmt = alterRoleStatement(role);
      expect(stmt).toMatch(/\bNOSUPERUSER\b/);
      expect(stmt).toMatch(/\bNOBYPASSRLS\b/);
      expect(stmt).toMatch(/\bNOCREATEROLE\b/);
      expect(stmt).not.toMatch(/(?<!NO)SUPERUSER\b/);
      expect(stmt).not.toMatch(/(?<!NO)BYPASSRLS\b/);
    },
  );

  it('sys_fn NOLOGIN; migrator anggota sys_fn tanpa INHERIT (ADR-002)', () => {
    expect(alterRoleStatement('sys_fn')).toMatch(/^ALTER ROLE sys_fn\s+NOLOGIN\b/);
    expect(script).toMatch(/GRANT sys_fn TO migrator WITH INHERIT FALSE, SET TRUE;/);
    expect(script).not.toMatch(/GRANT\s+sys_fn\s+TO\s+(?!migrator\b)/i);
  });

  it('database dimiliki migrator, bukan app/sys_relay', () => {
    expect(script).toMatch(/ALTER DATABASE :"db" OWNER TO migrator;/);
    expect(script).not.toMatch(/OWNER TO (app|sys_relay|sys_fn)\b/);
  });

  it('app/sys_relay tidak pernah diberi keanggotaan role pemilik', () => {
    expect(script).not.toMatch(/GRANT\s+(migrator|postgres)\s+TO/i);
  });

  it('password tidak di-hardcode (diambil dari env)', () => {
    expect(script).not.toMatch(/PASSWORD\s+'[^:]/);
  });

  it('docker-compose.yml memasang skrip ini ke /docker-entrypoint-initdb.d', () => {
    expect(compose).toMatch(/\.\/infra\/postgres\/init:\/docker-entrypoint-initdb\.d:ro/);
  });
});
