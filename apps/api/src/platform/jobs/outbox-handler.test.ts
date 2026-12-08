// PLATFORM-007 (tindak lanjut supervisor #30): tipe ketat `@OutboxHandler`. Baris `@ts-expect-error` diperiksa
// `tsc` (typecheck): bila decorator berhenti menolak kasus salah, typecheck gagal karena direktif tak terpakai.
import type { OrderPaidV1, ShiftOpenedV1 } from '@seduhin/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';

import type { Tx } from '../tenancy/with-tenant.js';
import { OutboxHandler, OutboxHandlerConfigError, outboxHandlerMetaOf } from './outbox-handler.js';
import type { OutboxEvent, OutboxHandlerMethod } from './outbox-handler.js';

const M = { name: 'core-pos.test', module: 'CORE_POS' } as const;

class Handlers {
  @OutboxHandler({ event: 'ShiftOpened@1', name: 'core-pos.shift', module: 'CORE_POS' })
  shift(_tx: Tx, e: OutboxEvent<ShiftOpenedV1>): Promise<string> {
    return Promise.resolve(e.payload.shiftId);
  }

  @OutboxHandler({ ...M, event: 'OrderPaid@1' }) // parameter boleh lebih sedikit
  noArgs(): Promise<void> {
    return Promise.resolve();
  }

  // @ts-expect-error payload OrderPaid untuk handler ShiftOpened@1
  @OutboxHandler({ ...M, event: 'ShiftOpened@1' })
  wrongPayload(_tx: Tx, e: OutboxEvent<OrderPaidV1>): Promise<string> {
    return Promise.resolve(e.payload.orderId);
  }

  // @ts-expect-error event tidak terdaftar di registry
  @OutboxHandler({ ...M, event: 'ShiftOpened@2' })
  unknownEvent(): Promise<void> {
    return Promise.resolve();
  }

  // @ts-expect-error handler wajib async (Promise)
  @OutboxHandler({ ...M, event: 'ShiftOpened@1' })
  notAsync(): void {
    return undefined;
  }

  // @ts-expect-error parameter pertama harus Tx
  @OutboxHandler({ ...M, event: 'ShiftOpened@1' })
  wrongTx(tx: string): Promise<string> {
    return Promise.resolve(tx);
  }
}

describe('@OutboxHandler tipe ketat (PLATFORM-007)', () => {
  it('signature handler = payload domain event registry; metadata tercatat per method', () => {
    type PayloadOf<K extends 'OrderPaid@1' | 'ShiftOpened@1'> = Parameters<
      OutboxHandlerMethod<K>
    >[1]['payload'];
    expectTypeOf<PayloadOf<'OrderPaid@1'>>().toEqualTypeOf<OrderPaidV1>();
    expectTypeOf<PayloadOf<'ShiftOpened@1'>>().toEqualTypeOf<ShiftOpenedV1>();
    expect(outboxHandlerMetaOf(Handlers.prototype, 'shift')).toEqual({
      event: 'ShiftOpened@1',
      name: 'core-pos.shift',
      module: 'CORE_POS',
    });
    expect(outboxHandlerMetaOf(Handlers.prototype, 'noArgs')?.event).toBe('OrderPaid@1');
    expect(outboxHandlerMetaOf(Handlers.prototype, 'missing')).toBeUndefined();
  });

  it('dipakai pada bukan-method → galat konfigurasi', () => {
    const decorate = OutboxHandler({ ...M, event: 'ShiftOpened@1' });
    expect(() => {
      decorate({}, 'field', { value: 1 } as never);
    }).toThrow(OutboxHandlerConfigError);
  });
});
