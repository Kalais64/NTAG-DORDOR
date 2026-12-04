import {
  CONTROLLER_WATERMARK,
  INJECTABLE_WATERMARK,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants.js';
import type { INestApplication } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';

type Ctor = abstract new (...args: never[]) => unknown;

/** Indeks parameter konstruktor yang tidak punya `@Inject(token)` (kosong bila kelas ber-metadata pustaka). */
function undeclaredParams(cls: Ctor): number[] {
  if (cls.length === 0 || Reflect.getMetadata(PARAMTYPES_METADATA, cls) !== undefined) return [];
  const declared = (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
    index: number;
  }[];
  return Array.from({ length: cls.length }, (_, i) => i).filter(
    (i) => !declared.some((d) => d.index === i),
  );
}

/**
 * Proyek ini sengaja TANPA `emitDecoratorMetadata` (isolatedModules + import type-only membuat metadata rapuh, dan
 * transform test tidak menjaminnya). Tanpa metadata, Nest diam-diam menyuntik `undefined` ke parameter konstruktor
 * yang tidak ber-`@Inject(token)`. Cek ini menggagalkan startup bila ada parameter seperti itu pada kelas
 * `@Injectable`/`@Controller`/`@Module` milik aplikasi.
 */
export function assertExplicitInjection(app: INestApplication): void {
  const missing: string[] = [];
  for (const mod of app.get(ModulesContainer).values()) {
    const classes = new Set<Ctor>([mod.metatype as Ctor]);
    for (const w of [...mod.providers.values(), ...mod.controllers.values()]) {
      const cls = w.metatype as Ctor | null;
      if (typeof cls !== 'function' || w.inject) continue; // factory: dependensi sudah eksplisit
      const decorated =
        Reflect.getMetadata(INJECTABLE_WATERMARK, cls) === true ||
        Reflect.getMetadata(CONTROLLER_WATERMARK, cls) === true;
      if (decorated) classes.add(cls);
    }
    for (const cls of classes) {
      for (const i of undeclaredParams(cls)) missing.push(`${cls.name}#${String(i)}`);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Parameter konstruktor tanpa @Inject(token): ${missing.join(', ')}`);
  }
}
