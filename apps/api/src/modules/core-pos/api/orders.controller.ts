import { Body, Controller, Inject, Post } from '@nestjs/common';
import { CreateCashOrderRequestSchema, CreateCashOrderResponseSchema } from '@seduhin/contracts';
import type { CreateCashOrderRequest } from '@seduhin/contracts';

import { CurrentAuth } from '../../../platform/auth/index.js';
import type { AuthPrincipal } from '../../../platform/auth/index.js';
import { ZodBody, encodeResponse } from '../../../platform/http/zod.js';
import { Idempotent, IdempotencyTx } from '../../../platform/idempotency/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { CreateCashOrder } from '../application/create-cash-order.js';

/**
 * CORE_POS-002 `POST /pos/orders` (Bearer PIN, header `Idempotency-Key` UUIDv7). 201 order `paid`; kirim ulang kunci
 * + body sama → respons tersimpan identik + `Idempotent-Replayed: true`. Body divalidasi di dalam transaksi
 * idempotensi, jadi 400 pun tidak meninggalkan rekaman.
 */
@Controller('pos')
export class PosOrdersController {
  constructor(@Inject(CreateCashOrder) private readonly createCashOrder: CreateCashOrder) {}

  @Post('orders')
  @Idempotent('pos.order.create_cash')
  async create(
    @CurrentAuth() auth: AuthPrincipal,
    @IdempotencyTx() tx: Tx,
    @Body(new ZodBody(CreateCashOrderRequestSchema)) body: CreateCashOrderRequest,
  ) {
    const res = await this.createCashOrder.execute(tx, auth, body);
    return encodeResponse(CreateCashOrderResponseSchema, res);
  }
}
