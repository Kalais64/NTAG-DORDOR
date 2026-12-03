/** Salah konfigurasi handler; dilempar saat definisi kelas (= saat modul dimuat, sebelum server menerima request). */
export class IdempotencyConfigError extends Error {
  override readonly name = 'IdempotencyConfigError';
}

interface HandlerMeta {
  scope?: string;
  externalEffect?: boolean;
}
type Method = (...args: never[]) => unknown;

const meta = new WeakMap<Method, HandlerMeta>();
const SCOPE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

function mark(fn: Method, patch: HandlerMeta, name: string | symbol): void {
  const next = { ...meta.get(fn), ...patch };
  if (next.scope !== undefined && next.externalEffect === true) {
    throw new IdempotencyConfigError(
      `${String(name)}: @Idempotent dilarang pada handler @ExternalEffect (pakai in_progress + rekonsiliasi provider)`,
    );
  }
  meta.set(fn, next);
}

/**
 * Tandai handler sebagai idempoten: wajib header `Idempotency-Key` (UUIDv7), rekaman disimpan di transaksi yang
 * sama dengan efek handler (lihat `IdempotencyInterceptor`). `scope` = `<modul>.<aksi>`, mis. `pos.order.create_cash`.
 */
export function Idempotent(scope: string) {
  if (!SCOPE.test(scope)) throw new IdempotencyConfigError(`scope tidak sah: '${scope}'`);
  return (_target: object, name: string | symbol, descriptor: PropertyDescriptor): void => {
    mark(descriptor.value as Method, { scope }, name);
  };
}

/** Handler dengan efek di luar DB (mis. tagihan QRIS di provider). Tidak boleh digabung dengan `@Idempotent`. */
export function ExternalEffect() {
  return (_target: object, name: string | symbol, descriptor: PropertyDescriptor): void => {
    mark(descriptor.value as Method, { externalEffect: true }, name);
  };
}

/** Scope `@Idempotent` milik method, atau `undefined` bila tidak ditandai. */
export function idempotencyScopeOf(fn: unknown): string | undefined {
  return typeof fn === 'function' ? meta.get(fn as Method)?.scope : undefined;
}
