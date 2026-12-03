import { describe, expect, it } from 'vitest';

import { canonicalJson, requestHash } from './canonical-hash.js';
import {
  ExternalEffect,
  Idempotent,
  IdempotencyConfigError,
  idempotencyScopeOf,
} from './idempotent.decorator.js';

describe('canonicalJson / requestHash', () => {
  it('urutan kunci objek tidak berpengaruh, urutan array berpengaruh', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,1]},"b":1}',
    );
    expect(requestHash('s', { a: 1, b: 2 })).toBe(requestHash('s', { b: 2, a: 1 }));
    expect(requestHash('s', [1, 2])).not.toBe(requestHash('s', [2, 1]));
  });

  it('scope ikut di-hash; body kosong = null; properti undefined diabaikan seperti JSON', () => {
    expect(requestHash('pos.order.create_cash', {})).not.toBe(requestHash('other', {}));
    expect(requestHash('s', undefined)).toBe(requestHash('s', null));
    expect(requestHash('s', { a: 1, b: undefined })).toBe(requestHash('s', { a: 1 }));
    expect(requestHash('s', {})).toMatch(/^[0-9a-f]{64}$/);
  });

  it('menolak nilai non-JSON (bigint, fungsi)', () => {
    expect(() => canonicalJson({ a: 1n })).toThrow(TypeError);
    expect(() => canonicalJson({ a: () => 1 })).toThrow(TypeError);
  });
});

describe('@Idempotent / @ExternalEffect', () => {
  it('menyimpan scope pada method', () => {
    class Ctl {
      @Idempotent('pos.order.create_cash')
      create() {
        return 1;
      }
      plain() {
        return 2;
      }
    }
    const method = (name: string): unknown =>
      Object.getOwnPropertyDescriptor(Ctl.prototype, name)?.value;
    expect(idempotencyScopeOf(method('create'))).toBe('pos.order.create_cash');
    expect(idempotencyScopeOf(method('plain'))).toBeUndefined();
  });

  it('menolak saat definisi kelas (startup) bila handler juga @ExternalEffect, urutan apa pun', () => {
    expect(() => {
      class A {
        @Idempotent('qris.create')
        @ExternalEffect()
        create() {
          return 1;
        }
      }
      return A;
    }).toThrow(IdempotencyConfigError);
    expect(() => {
      class B {
        @ExternalEffect()
        @Idempotent('qris.create')
        create() {
          return 1;
        }
      }
      return B;
    }).toThrow(IdempotencyConfigError);
  });

  it('menolak scope kosong atau tidak berformat modul.aksi', () => {
    for (const bad of ['', 'Pos Order', 'x']) {
      expect(() => Idempotent(bad)).toThrow(IdempotencyConfigError);
    }
  });
});
