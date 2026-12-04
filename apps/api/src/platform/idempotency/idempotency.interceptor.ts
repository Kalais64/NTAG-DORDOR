import {
  ERROR_STATUS,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
  IdempotencyKeySchema,
} from '@seduhin/contracts';
import { and, eq, sql } from 'drizzle-orm';

import type { TenantContext } from '../tenancy/tenant-context.js';
import { idempotencyRecord } from '../tenancy/schema.js';
import type { TenantDb, Tx } from '../tenancy/with-tenant.js';
import { requestHash } from './canonical-hash.js';

/** Masa simpan rekaman (aturan sistem, ERD §3). Pembersihan = job pg-boss terpisah (di luar PLATFORM-003). */
export const IDEMPOTENCY_TTL_DAYS = 30;
const KEY_HEADER = IDEMPOTENCY_KEY_HEADER.toLowerCase();
const LOCK_NOT_AVAILABLE = '55P03';

type IdempotencyCode =
  'IDEMPOTENCY_KEY_INVALID' | 'IDEMPOTENCY_KEY_REUSED' | 'IDEMPOTENCY_IN_PROGRESS';
const MESSAGES: Record<IdempotencyCode, string> = {
  IDEMPOTENCY_KEY_INVALID: `Header ${IDEMPOTENCY_KEY_HEADER} wajib berisi UUIDv7`,
  IDEMPOTENCY_KEY_REUSED: 'Kunci idempotensi sudah dipakai untuk permintaan lain',
  IDEMPOTENCY_IN_PROGRESS: 'Permintaan dengan kunci ini masih diproses',
};

export interface IdempotentRequest {
  /** Header request (nama huruf kecil, seperti Node/Fastify). */
  headers: Readonly<Record<string, string | string[] | undefined>>;
  /** Parameter path route (mis. `{ id }` pada `/orders/:id/pay`); ikut di-hash. */
  params?: Readonly<Record<string, string>>;
  body: unknown;
}
/** Hasil handler: `body` harus bisa di-JSON-kan (uang sudah di-encode lewat codec kontrak). */
export interface HandlerResult {
  status: number;
  body: unknown;
}
export interface IdempotentResponse extends HandlerResult {
  headers: Record<string, string>;
}
export interface IdempotencyOptions {
  /** Lama menunggu permintaan paralel berkunci sama sebelum 409 `IDEMPOTENCY_IN_PROGRESS`. */
  lockTimeoutMs?: number;
}

/** Respons final yang dibawa keluar transaksi lewat throw (sekaligus memicu rollback). */
class Outcome extends Error {
  constructor(readonly response: IdempotentResponse) {
    super(`idempotency outcome ${String(response.status)}`);
  }
}
const fail = (code: IdempotencyCode) =>
  new Outcome({ status: ERROR_STATUS[code], headers: {}, body: { code, message: MESSAGES[code] } });

/**
 * Inti interceptor `@Idempotent` (PLATFORM-003), tanpa ketergantungan framework; adapter Nest hanya membaca
 * scope dari `idempotencyScopeOf(handler)` lalu memanggil `handle`.
 *
 * Satu transaksi `withTenant`: klaim kunci (insert `in_progress`, UNIQUE(tenant_id, key)) → handler → `completed`
 * + respons. Permintaan paralel berkunci sama tertahan di indeks unik sampai transaksi pertama selesai, lalu
 * menerima replay (commit) atau diproses (rollback); lewat `lockTimeoutMs` → 409. Hanya 2xx yang disimpan:
 * respons non-2xx dan galat membatalkan transaksi, jadi efek handler dan rekaman ikut batal.
 */
export class IdempotencyInterceptor {
  private readonly lockTimeout: string;

  constructor(
    private readonly tenantDb: TenantDb,
    options: IdempotencyOptions = {},
  ) {
    this.lockTimeout = `${String(options.lockTimeoutMs ?? 5000)}ms`;
  }

  async handle(
    ctx: TenantContext,
    scope: string,
    req: IdempotentRequest,
    handler: (tx: Tx) => Promise<HandlerResult>,
  ): Promise<IdempotentResponse> {
    const header = req.headers[KEY_HEADER];
    const key = IdempotencyKeySchema.safeParse(header);
    if (!key.success) return fail('IDEMPOTENCY_KEY_INVALID').response;
    const hash = requestHash(scope, req.params ?? {}, req.body);

    try {
      return await this.tenantDb.withTenant(ctx, async (tx) => {
        const replay = await this.claim(tx, ctx, key.data, scope, hash);
        if (replay) return replay;
        const result = await handler(tx);
        if (result.status < 200 || result.status > 299) {
          throw new Outcome({ ...result, headers: {} }); // rollback: efek & rekaman batal
        }
        // Body dikembalikan dari jsonb tersimpan: respons pertama dan replay identik (urutan kunci jsonb).
        const [stored] = await tx
          .update(idempotencyRecord)
          .set({
            status: 'completed',
            responseStatus: result.status,
            responseBody: result.body ?? null,
            updatedAt: sql`now()`,
          })
          .where(
            and(eq(idempotencyRecord.tenantId, ctx.tenantId), eq(idempotencyRecord.key, key.data)),
          )
          .returning({ body: idempotencyRecord.responseBody });
        return { status: result.status, body: stored?.body ?? null, headers: {} };
      });
    } catch (err) {
      if (err instanceof Outcome) return err.response;
      throw err; // termasuk galat lock dari handler: bukan urusan kunci idempotensi → 5xx
    }
  }

  /**
   * Klaim kunci untuk transaksi ini. Mengembalikan respons replay bila kunci sudah selesai. Hanya di fase ini
   * `lock_not_available` (menunggu transaksi lain berkunci sama melewati `lockTimeoutMs`) berarti 409.
   */
  private async claim(
    tx: Tx,
    ctx: TenantContext,
    key: string,
    scope: string,
    hash: string,
  ): Promise<IdempotentResponse | undefined> {
    try {
      return await this.claimOrReplay(tx, ctx, key, scope, hash);
    } catch (err) {
      if (sqlState(err) === LOCK_NOT_AVAILABLE) throw fail('IDEMPOTENCY_IN_PROGRESS');
      throw err;
    }
  }

  private async claimOrReplay(
    tx: Tx,
    ctx: TenantContext,
    key: string,
    scope: string,
    hash: string,
  ): Promise<IdempotentResponse | undefined> {
    const prev = await tx.execute<{ v: string }>(sql`select current_setting('lock_timeout') as v`);
    await this.setLockTimeout(tx, this.lockTimeout);
    const expiresAt = sql`now() + make_interval(days => ${IDEMPOTENCY_TTL_DAYS})`;
    const inserted = await tx
      .insert(idempotencyRecord)
      .values({ tenantId: ctx.tenantId, key, scope, requestHash: hash, expiresAt })
      .onConflictDoNothing({ target: [idempotencyRecord.tenantId, idempotencyRecord.key] })
      .returning({ id: idempotencyRecord.id });

    let replay: IdempotentResponse | undefined;
    if (inserted.length === 0) {
      const [row] = await tx
        .select({
          requestHash: idempotencyRecord.requestHash,
          status: idempotencyRecord.status,
          responseStatus: idempotencyRecord.responseStatus,
          responseBody: idempotencyRecord.responseBody,
          expired: sql<boolean>`${idempotencyRecord.expiresAt} <= now()`,
        })
        .from(idempotencyRecord)
        .where(and(eq(idempotencyRecord.tenantId, ctx.tenantId), eq(idempotencyRecord.key, key)))
        .for('update');
      if (!row) throw fail('IDEMPOTENCY_IN_PROGRESS'); // dihapus di antara insert dan select
      if (row.expired) {
        // Kedaluwarsa = dianggap tidak ada; ditimpa (pembersihan fisik oleh job terpisah).
        await tx
          .update(idempotencyRecord)
          .set({
            scope,
            requestHash: hash,
            status: 'in_progress',
            responseStatus: null,
            responseBody: null,
            expiresAt,
            updatedAt: sql`now()`,
          })
          .where(and(eq(idempotencyRecord.tenantId, ctx.tenantId), eq(idempotencyRecord.key, key)));
      } else if (row.requestHash !== hash) {
        throw fail('IDEMPOTENCY_KEY_REUSED');
      } else if (row.status !== 'completed' || row.responseStatus === null) {
        throw fail('IDEMPOTENCY_IN_PROGRESS');
      } else {
        replay = {
          status: row.responseStatus,
          body: row.responseBody,
          headers: { [IDEMPOTENT_REPLAYED_HEADER]: 'true' },
        };
      }
    }
    await this.setLockTimeout(tx, prev.rows[0]?.v ?? '0');
    return replay;
  }

  private async setLockTimeout(tx: Tx, value: string): Promise<void> {
    await tx.execute(sql`select set_config('lock_timeout', ${value}, true)`);
  }
}

function sqlState(err: unknown): string | undefined {
  for (
    let e: unknown = err;
    typeof e === 'object' && e !== null;
    e = (e as { cause?: unknown }).cause
  ) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}
