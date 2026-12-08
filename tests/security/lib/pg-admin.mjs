// Akses DB uji untuk fixture & bukti di test keamanan (tanpa dependensi: memakai `psql`). Bukan file test.
//
// Env:  E2E_DB_URL      URL superuser/migrator DB API uji LOKAL (fixture: nonaktifkan staf, cabut perangkat, kunci tabel)
//       E2E_APP_DB_URL  URL role `app` (NOBYPASSRLS) DB yang sama — uji RLS langsung
//       E2E_PSQL        path psql (default `psql` di PATH)
// Kosong → test yang membutuhkannya dilewati DINAMIS (`t.skip`). Jangan diarahkan ke DB produksi/kafe.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export const DB = process.env.E2E_DB_URL;
export const APP_DB = process.env.E2E_APP_DB_URL;
const PSQL = process.env.E2E_PSQL ?? 'psql';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
/** Literal SQL aman untuk nilai uji (uuid/hex/teks tanpa kutip). */
export const lit = (v) => `'${String(v).replaceAll("'", "''")}'`;

/** Jalankan SQL (autocommit per perintah), hasil baris → array kolom (`|`). Galat SQL → throw. */
export function q(sql, url = DB) {
  const r = spawnSync(PSQL, ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', url, '-c', sql], {
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`psql: ${r.stderr || r.error?.message}`);
  return r.stdout
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => l.split('|'));
}
/** Nilai tunggal (baris 1 kolom 1). */
export const q1 = (sql, url = DB) => q(sql, url)[0]?.[0];

/** Coba SQL; kembalikan pesan galat (atau null bila sukses). */
export function qErr(sql, url = DB) {
  try {
    q(sql, url);
    return null;
  } catch (e) {
    return e.message;
  }
}

/**
 * Tahan transaksi terbuka yang memegang kunci (mis. `LOCK TABLE …` / `SELECT … FOR UPDATE`) sampai `release()`.
 * Dipakai untuk membekukan request API di tengah transaksinya secara deterministik.
 */
export async function holdLock(lockSql) {
  const p = spawn(PSQL, ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', DB], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (err += d));
  const exited = new Promise((res) => p.on('exit', res));
  p.stdin.write(`BEGIN;\n${lockSql};\nSELECT 'LOCKED';\n`);
  const t0 = Date.now();
  while (!out.includes('LOCKED')) {
    if (err || Date.now() - t0 > 5000) {
      p.kill();
      throw new Error(`holdLock gagal: ${err || 'timeout'}`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return {
    async release() {
      p.stdin.end('COMMIT;\n');
      await exited;
    },
  };
}

/** Tunggu sampai ≥n backend role `app` menunggu kunci (request API tertahan di transaksinya). */
export async function waitAppBlocked(n = 1, timeoutMs = 5000) {
  const t0 = Date.now();
  for (;;) {
    const c = Number(
      q1(
        "select count(*) from pg_stat_activity where usename = 'app' and wait_event_type = 'Lock'",
      ),
    );
    if (c >= n) return c;
    if (Date.now() - t0 > timeoutMs) throw new Error(`tidak ada request app yang tertahan (${c})`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
