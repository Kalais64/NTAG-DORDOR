// PLATFORM-007 (tindak lanjut supervisor #30): tipe ketat `@OutboxHandler`. Baris `@ts-expect-error` diperiksa
// `tsc` (typecheck): bila decorator berhenti menolak kasus salah, typecheck gagal karena direktif tak terpakai.
import { EDGES, EVENT_REGISTRY } from '@seduhin/contracts';
import type { ModuleCode, OrderPaidV1, ShiftOpenedV1 } from '@seduhin/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';

import type { Tx } from '../tenancy/with-tenant.js';
import {
  OutboxHandler,
  OutboxHandlerConfigError,
  assertHandlers,
  outboxHandlerMetaOf,
} from './outbox-handler.js';
import type {
  BoundOutboxHandler,
  EventCatalog,
  OutboxEvent,
  OutboxHandlerMeta,
  OutboxHandlerMethod,
} from './outbox-handler.js';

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

const catalogWith = (extra: Record<string, ModuleCode[]>): EventCatalog =>
  new Map(
    [...EVENT_REGISTRY].map(([k, d]) => [
      k,
      { ...d, listeners: [...d.listeners, ...(extra[k] ?? [])] },
    ]),
  );
const bound = (event: string, name: string, module: string): BoundOutboxHandler => ({
  meta: { event, name, module } as OutboxHandlerMeta,
  handle: () => Promise.resolve(),
});

describe('assertHandlers pagar startup (PLATFORM-009 AC4)', () => {
  const catalog = catalogWith({ 'OrderPaid@1': ['MOD_KDS', 'MOD_TABLE_QR'] });
  const check =
    (h: BoundOutboxHandler, c: EventCatalog = catalog, edges = EDGES) =>
    () => {
      assertHandlers([h], c, edges);
    };

  it('pasangan (event, modul) di listeners → lolos, termasuk modul opsional bernama bertanda hubung', () => {
    expect(check(bound('OrderPaid@1', 'mod-kds.ticket', 'MOD_KDS'))).not.toThrow();
    expect(check(bound('OrderPaid@1', 'mod-table-qr.bill', 'MOD_TABLE_QR'))).not.toThrow();
  });

  it('pasangan di luar listeners → gagal (katalog produksi belum punya pendengar)', () => {
    expect(check(bound('OrderPaid@1', 'mod-kds.ticket', 'MOD_KDS'), EVENT_REGISTRY)).toThrow(
      /MOD_KDS bukan pendengar OrderPaid@1/,
    );
    expect(check(bound('ShiftOpened@1', 'mod-kds.shift', 'MOD_KDS'))).toThrow(/bukan pendengar/);
  });

  it('modul tidak terdaftar / belum tersedia / nama tanpa prefiks modul → gagal', () => {
    expect(check(bound('OrderPaid@1', 'mod-x.paid', 'MOD_X'))).toThrow(/MOD_X tidak terdaftar/);
    expect(check(bound('OrderPaid@1', 'mod-crm.paid', 'MOD_CRM'))).toThrow(/belum tersedia/);
    expect(check(bound('OrderPaid@1', 'core-pos.paid', 'MOD_KDS'))).toThrow(/'mod-kds\.<aksi>'/);
  });

  it('tepi pendengar → pemancar tidak ada di EDGES → gagal menyebut tepi (validateMatrix)', () => {
    const edges = EDGES.filter((e) => !(e.from === 'MOD_KDS' && e.to === 'CORE_POS'));
    expect(check(bound('OrderPaid@1', 'mod-kds.ticket', 'MOD_KDS'), catalog, edges)).toThrow(
      /MOD_KDS mendengar OrderPaid@1 tanpa tepi MOD_KDS -> CORE_POS/,
    );
    expect(check(bound('OrderPaid@1', 'mod-kds.ticket', 'MOD_KDS'), catalog, edges)).toThrow(
      OutboxHandlerConfigError,
    );
  });
});
