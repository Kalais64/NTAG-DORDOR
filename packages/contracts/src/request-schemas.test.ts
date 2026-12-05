// QA-E3-02 (drill E3, keputusan supervisor 2026-12-05): tenant/outlet tidak pernah datang dari input pengguna.
// Walk setiap skema request yang diekspor (`*RequestSchema`/`*QuerySchema`/`*ParamsSchema`): tidak ada kunci
// tenant/outlet di kedalaman mana pun, dan setiap objek strict → kunci asing (mis. `tenantId`) = 400 VALIDATION.
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import * as contracts from './index.js';

const FORBIDDEN_KEY = /^(tenant|outlet)_?id$|^(tid|oid)$/i;
/** Pengecualian ber-review (mis. outlet tujuan transfer stok kelak): `'<Skema>.<path>'`. Kosong = belum ada. */
const ALLOWED_KEYS: readonly string[] = [];

const isSchema = (v: unknown): v is z.ZodType => typeof v === 'object' && v !== null && '_zod' in v;

const requestSchemas: [string, z.ZodType][] = Object.entries(
  contracts as Record<string, unknown>,
).flatMap(([name, v]) =>
  /(Request|Query|Params)Schema$/.test(name) && isSchema(v)
    ? [[name, v] as [string, z.ZodType]]
    : [],
);

interface Node {
  path: string;
  key?: string;
  strict?: boolean;
}

/** Semua objek dan kunci di dalam skema (union, array, optional, pipe/codec, lazy, …) lewat `_zod.def`. */
function walk(schema: z.ZodType, path: string, out: Node[], seen = new Set<unknown>()): Node[] {
  if (seen.has(schema)) return out;
  seen.add(schema);
  const def = schema._zod.def as unknown as Record<string, unknown>;
  if (def.type === 'object') {
    const catchall = def.catchall as z.ZodType | undefined;
    out.push({ path, strict: catchall?._zod.def.type === 'never' });
    for (const [key, child] of Object.entries(def.shape as Record<string, z.ZodType>)) {
      out.push({ path: `${path}.${key}`, key });
      walk(child, `${path}.${key}`, out, seen);
    }
    return out;
  }
  if (def.type === 'lazy') walk((def.getter as () => z.ZodType)(), path, out, seen);
  for (const value of Object.values(def)) {
    if (isSchema(value)) walk(value, path, out, seen);
    else if (Array.isArray(value)) for (const v of value) if (isSchema(v)) walk(v, path, out, seen);
  }
  return out;
}

describe('skema request tanpa konteks tenant (QA-E3-02)', () => {
  it('menemukan skema request (cegah lulus kosong)', () => {
    expect(requestSchemas.map(([n]) => n)).toEqual(
      expect.arrayContaining([
        'PinLoginRequestSchema',
        'OpenShiftRequestSchema',
        'CreateCashOrderRequestSchema',
      ]),
    );
  });

  it('tidak ada kunci tenantId/tenant_id/outletId/outlet_id/tid/oid di kedalaman mana pun', () => {
    const offenders = requestSchemas
      .flatMap(([name, s]) => walk(s, name, []))
      .filter((n) => n.key !== undefined && FORBIDDEN_KEY.test(n.key))
      .map((n) => n.path)
      .filter((p) => !ALLOWED_KEYS.includes(p));
    expect(offenders).toEqual([]);
  });

  it('setiap objek di skema request strict (kunci asing → 400, bukan diabaikan)', () => {
    const objects = requestSchemas.flatMap(([name, s]) =>
      walk(s, name, []).filter((n) => n.strict !== undefined),
    );
    expect(objects.length).toBeGreaterThanOrEqual(5); // 3 akar + lines[] + payment
    expect(objects.filter((n) => n.strict !== true).map((n) => n.path)).toEqual([]);
    for (const [name, s] of requestSchemas) {
      const r = s.safeParse({ tenantId: '019300aa-0000-7000-8000-000000000001' });
      const unknown = r.error?.issues.some(
        (i) => i.code === 'unrecognized_keys' && i.keys.includes('tenantId'),
      );
      expect({ name, unknown }).toEqual({ name, unknown: true });
    }
  });

  it('walker menangkap mutan drill E3 (tenantId opsional di dalam union/array/pipe)', async () => {
    const { z } = await import('zod');
    const mutant = z.strictObject({
      id: z.uuid(),
      lines: z.array(z.union([z.strictObject({ tenantId: z.uuid().optional() }), z.string()])),
      loose: z.object({ a: z.string() }).pipe(z.object({ a: z.string() })),
    });
    const nodes = walk(mutant, 'M', []);
    expect(nodes.filter((n) => n.key !== undefined && FORBIDDEN_KEY.test(n.key))).toHaveLength(1);
    expect(nodes.filter((n) => n.strict === false).map((n) => n.path)).toEqual([
      'M.loose',
      'M.loose',
    ]);
  });
});
