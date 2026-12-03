/** Salah konfigurasi handler; dilempar saat definisi kelas (= saat modul dimuat, sebelum server menerima request). */
export class IdempotencyConfigError extends Error {
  override readonly name = 'IdempotencyConfigError';
}

interface HandlerMeta {
  scope?: string;
  externalEffect?: boolean;
}

/**
 * Metadata berkunci (prototype, nama method), bukan fungsi: dekorator lain yang mengganti `descriptor.value`
 * (membungkus method) tidak memutus metadata, apa pun urutan dekoratornya.
 */
const meta = new WeakMap<object, Map<string | symbol, HandlerMeta>>();
const SCOPE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

function mark(target: object, name: string | symbol, patch: HandlerMeta): void {
  let byName = meta.get(target);
  if (!byName) meta.set(target, (byName = new Map<string | symbol, HandlerMeta>()));
  const next = { ...byName.get(name), ...patch };
  if (next.scope !== undefined && next.externalEffect === true) {
    throw new IdempotencyConfigError(
      `${String(name)}: @Idempotent dilarang pada handler @ExternalEffect (pakai in_progress + rekonsiliasi provider)`,
    );
  }
  byName.set(name, next);
}

/**
 * Tandai handler sebagai idempoten: wajib header `Idempotency-Key` (UUIDv7), rekaman disimpan di transaksi yang
 * sama dengan efek handler (lihat `IdempotencyInterceptor`). `scope` = `<modul>.<aksi>`, mis. `pos.order.create_cash`.
 */
export function Idempotent(scope: string) {
  if (!SCOPE.test(scope)) throw new IdempotencyConfigError(`scope tidak sah: '${scope}'`);
  return (target: object, name: string | symbol): void => {
    mark(target, name, { scope });
  };
}

/** Handler dengan efek di luar DB (mis. tagihan QRIS di provider). Tidak boleh digabung dengan `@Idempotent`. */
export function ExternalEffect() {
  return (target: object, name: string | symbol): void => {
    mark(target, name, { externalEffect: true });
  };
}

/** Scope `@Idempotent` milik method `name` pada `target` (prototype kelas), atau `undefined`. */
export function idempotencyScopeOf(target: object, name: string | symbol): string | undefined {
  return meta.get(target)?.get(name)?.scope;
}
