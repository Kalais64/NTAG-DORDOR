import { Logger } from '@nestjs/common';
import type pg from 'pg';

/**
 * Pasang handler `error` pada pool pg. Tanpa handler, galat koneksi idle (mis. 57P01 `admin_shutdown` saat Postgres
 * restart, atau saat container test ditutup ketika pool baru selesai `end()`) dilempar sebagai event `error` tanpa
 * pendengar → proses API mati / Vitest "Unhandled Error". Klien yang galat sudah dikeluarkan pool (pg-pool), jadi
 * cukup dicatat; query berikutnya membuka koneksi baru.
 */
export function withPoolErrorLog(pool: pg.Pool, name: string): pg.Pool {
  const logger = new Logger(`PgPool:${name}`);
  pool.on('error', (err: Error & { code?: string }) => {
    logger.warn(`koneksi idle putus (${err.code ?? 'tanpa kode'}): ${err.message}`);
  });
  return pool;
}
