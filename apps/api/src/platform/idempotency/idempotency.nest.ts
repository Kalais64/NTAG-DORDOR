import { Inject, Injectable, RequestMethod, createParamDecorator } from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor, OnModuleInit } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { defer, lastValueFrom } from 'rxjs';
import type { Observable } from 'rxjs';

import { requestTenant } from '../http/request-context.js';
import type { Tx } from '../tenancy/with-tenant.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';
import { IdempotencyConfigError, idempotencyScopeOf } from './idempotent.decorator.js';

const txOf = new WeakMap<object, Tx>();
const WRITE_METHODS = new Set([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
]);

/** Transaksi `withTenant` milik interceptor idempotensi: efek handler `@Idempotent` wajib memakainya. */
export const IdempotencyTx = createParamDecorator((_: unknown, ctx: ExecutionContext): Tx => {
  const tx = txOf.get(ctx.switchToHttp().getRequest<object>());
  if (!tx) throw new IdempotencyConfigError('@IdempotencyTx hanya untuk handler @Idempotent');
  return tx;
});

/**
 * Adapter Nest untuk `IdempotencyInterceptor` (APP_INTERCEPTOR). Saat startup memindai semua controller: handler
 * `@Idempotent` harus route tulis (POST/PUT/PATCH/DELETE), lalu dipetakan dari fungsi final (`getHandler()`).
 * Body handler harus sudah JSON wire (`encodeResponse`), karena disimpan di jsonb untuk replay.
 */
@Injectable()
export class IdempotencyNestInterceptor implements NestInterceptor, OnModuleInit {
  private readonly scopes = new Map<unknown, string>();

  constructor(
    @Inject(IdempotencyInterceptor) private readonly core: IdempotencyInterceptor,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(MetadataScanner) private readonly scanner: MetadataScanner,
  ) {}

  onModuleInit(): void {
    for (const { metatype } of this.discovery.getControllers()) {
      const proto = (metatype as { prototype?: object } | null)?.prototype;
      if (!proto) continue;
      for (const name of this.scanner.getAllMethodNames(proto)) {
        const scope = idempotencyScopeOf(proto, name);
        if (scope === undefined) continue;
        const fn = (proto as Record<string, unknown>)[name];
        const method = Reflect.getMetadata(METHOD_METADATA, fn as object) as unknown;
        const isRoute = Reflect.getMetadata(PATH_METADATA, fn as object) !== undefined;
        if (!isRoute || !WRITE_METHODS.has(method as RequestMethod)) {
          throw new IdempotencyConfigError(
            `${name}: @Idempotent hanya pada route POST/PUT/PATCH/DELETE`,
          );
        }
        this.scopes.set(fn, scope);
      }
    }
  }

  /** Untuk test startup: scope yang terdaftar per handler. */
  registeredScope(handler: unknown): string | undefined {
    return this.scopes.get(handler);
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const scope = this.scopes.get(context.getHandler());
    if (scope === undefined) return next.handle();
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();
    const ctx = requestTenant(req);
    if (!ctx) throw new IdempotencyConfigError(`${scope}: route @Idempotent tanpa konteks tenant`);
    const params = (req.params ?? {}) as Record<string, string>;
    const request = { headers: req.headers, params, body: req.body };
    return defer(async () => {
      const res = await this.core.handle(ctx, scope, request, async (tx) => {
        txOf.set(req, tx);
        try {
          const body: unknown = await lastValueFrom(next.handle(), { defaultValue: null });
          return { status: reply.statusCode, body };
        } finally {
          txOf.delete(req);
        }
      });
      void reply.status(res.status).headers(res.headers);
      return res.body;
    });
  }
}
