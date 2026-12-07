// Database terisolasi untuk test integrasi (*.int.test.ts). Satu panggilan = satu database baru,
// jadi file test bisa paralel dan diulang tanpa sisa.
//   - TEST_DATABASE_URL terisi (cluster lokal, `pnpm test:integration:local`): CREATE DATABASE unik di cluster
//     itu, dikeraskan oleh infra/postgres/init/10-roles.sh (SEDUHIN_INIT_ROLES=0), di-DROP saat stop().
//     Password role dari env DB_MIGRATOR_PASSWORD / DB_APP_PASSWORD / DB_SYS_RELAY_PASSWORD /
//     DB_SYS_BOSS_PASSWORD.
//   - Tidak terisi (CI): container Postgres baru via Testcontainers, image sama dengan docker-compose.yml,
//     skrip init yang sama.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import pg from 'pg';

export type DbRole = 'admin' | 'migrator' | 'app' | 'sys_relay' | 'sys_boss';

export interface TestDatabase {
  readonly mode: 'local' | 'testcontainers';
  readonly database: string;
  /** Connection string untuk role tersebut (pg Pool, Drizzle, pg-boss). `admin` = superuser bootstrap. */
  url(role: DbRole): string;
  /** Client yang sudah terhubung; ditutup otomatis oleh stop(). */
  connect(role: DbRole): Promise<pg.Client>;
  /** Tutup semua client lalu hapus database/container. */
  stop(): Promise<void>;
}

const INIT_SCRIPT = fileURLToPath(new URL('../init/10-roles.sh', import.meta.url));
const COMPOSE_FILE = fileURLToPath(new URL('../../../docker-compose.yml', import.meta.url));
const DEFAULT_PG_BIN = '/opt/homebrew/opt/postgresql@16/bin';
const APP_ROLES = ['migrator', 'app', 'sys_relay', 'sys_fn', 'sys_boss'] as const;

interface Target {
  host: string;
  port: number;
  database: string;
  users: Record<DbRole, { user: string; password: string }>;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} wajib diisi saat TEST_DATABASE_URL dipakai (jalankan lewat pnpm test:integration:local)`,
    );
  }
  return value;
}

function makeHandle(
  mode: TestDatabase['mode'],
  target: Target,
  cleanup: () => Promise<void>,
): TestDatabase {
  const clients: pg.Client[] = [];
  const url = (role: DbRole): string => {
    const { user, password } = target.users[role];
    return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${target.host}:${String(target.port)}/${encodeURIComponent(target.database)}`;
  };
  return {
    mode,
    database: target.database,
    url,
    async connect(role) {
      // Postgres di container bisa sempat restart setelah init; coba ulang hingga 30 detik.
      const deadline = Date.now() + 30_000;
      for (;;) {
        const client = new pg.Client({ connectionString: url(role) });
        try {
          await client.connect();
          clients.push(client);
          return client;
        } catch (err) {
          await client.end().catch(() => undefined);
          if (Date.now() > deadline) throw err;
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    },
    async stop() {
      await Promise.all(clients.splice(0).map((c) => c.end().catch(() => undefined)));
      await cleanup();
    },
  };
}

async function startLocal(adminUrl: string): Promise<TestDatabase> {
  const admin = new URL(adminUrl);
  const host = admin.hostname;
  const port = Number(admin.port || '5432');
  const adminUser = decodeURIComponent(admin.username);
  const adminPassword = decodeURIComponent(admin.password);
  const adminDb = decodeURIComponent(admin.pathname.slice(1)) || 'postgres';
  const users: Target['users'] = {
    admin: { user: adminUser, password: adminPassword },
    migrator: { user: 'migrator', password: requireEnv('DB_MIGRATOR_PASSWORD') },
    app: { user: 'app', password: requireEnv('DB_APP_PASSWORD') },
    sys_relay: { user: 'sys_relay', password: requireEnv('DB_SYS_RELAY_PASSWORD') },
    sys_boss: { user: 'sys_boss', password: requireEnv('DB_SYS_BOSS_PASSWORD') },
  };

  const adminClient = new pg.Client({ connectionString: adminUrl });
  await adminClient.connect();
  try {
    const { rows } = await adminClient.query<{ n: number }>(
      'select count(*)::int as n from pg_roles where rolname = any($1)',
      [APP_ROLES],
    );
    if (rows[0]?.n !== APP_ROLES.length) {
      throw new Error(
        `role ${APP_ROLES.join('/')} belum lengkap di ${host}:${String(port)}; jalankan: pnpm db:local:up`,
      );
    }
  } finally {
    await adminClient.end();
  }

  const database = `t_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
  const pgBin =
    process.env.SEDUHIN_PG_BIN ?? (existsSync(DEFAULT_PG_BIN) ? DEFAULT_PG_BIN : undefined);
  await promisify(execFile)('bash', [INIT_SCRIPT], {
    env: {
      ...process.env,
      PATH: pgBin ? `${pgBin}${path.delimiter}${process.env.PATH ?? ''}` : process.env.PATH,
      PGHOST: host,
      PGPORT: String(port),
      PGPASSWORD: adminPassword,
      POSTGRES_USER: adminUser,
      POSTGRES_DB: adminDb,
      SEDUHIN_DATABASES: database,
      SEDUHIN_INIT_ROLES: '0',
    },
  });

  return makeHandle('local', { host, port, database, users }, async () => {
    const client = new pg.Client({ connectionString: adminUrl });
    await client.connect();
    try {
      await client.query(`drop database if exists "${database}" with (force)`);
    } finally {
      await client.end();
    }
  });
}

async function startContainer(): Promise<TestDatabase> {
  const image = /^\s*image:\s*(postgres:\S+)\s*$/m.exec(readFileSync(COMPOSE_FILE, 'utf8'))?.[1];
  if (!image) throw new Error('image postgres tidak ditemukan di docker-compose.yml');
  const database = 'seduhin';
  const users: Target['users'] = {
    admin: { user: 'postgres', password: 'test-superuser-pw' },
    migrator: { user: 'migrator', password: 'test-migrator-pw' },
    app: { user: 'app', password: 'test-app-pw' },
    sys_relay: { user: 'sys_relay', password: 'test-relay-pw' },
    sys_boss: { user: 'sys_boss', password: 'test-boss-pw' },
  };
  const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
  const container = await new PostgreSqlContainer(image)
    .withDatabase(database)
    .withUsername(users.admin.user)
    .withPassword(users.admin.password)
    .withEnvironment({
      DB_MIGRATOR_PASSWORD: users.migrator.password,
      DB_APP_PASSWORD: users.app.password,
      DB_SYS_RELAY_PASSWORD: users.sys_relay.password,
      DB_SYS_BOSS_PASSWORD: users.sys_boss.password,
    })
    .withCopyFilesToContainer([
      { source: INIT_SCRIPT, target: '/docker-entrypoint-initdb.d/10-roles.sh', mode: 0o755 },
    ])
    .start();
  return makeHandle(
    'testcontainers',
    { host: container.getHost(), port: container.getPort(), database, users },
    async () => {
      await container.stop();
    },
  );
}

/** Database Postgres 16 asli dengan role migrator/app/sys_relay/sys_fn/sys_boss, terisolasi per pemanggilan. */
export async function startTestDatabase(): Promise<TestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_URL;
  return adminUrl ? startLocal(adminUrl) : startContainer();
}
