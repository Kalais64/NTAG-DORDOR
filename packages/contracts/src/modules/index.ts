import { z } from 'zod';

/**
 * Module Dependency Matrix (PLATFORM-009, ADR-001 §3) — SATU sumber: `docs/processes/README.md` + ARCH §2 dikodekan di sini
 * dan diuji mesin (`validateMatrix`). Modul inti selalu aktif (tanpa baris `outlet_module`); opsional = per outlet.
 */
export const MODULE_CODES = [
  'CORE_IAM',
  'CORE_CATALOG',
  'CORE_POS',
  'CORE_SHIFT',
  'CORE_DEVICE',
  'CORE_REPORT',
  'MOD_TABLE_QR',
  'MOD_KDS',
  'MOD_CRM',
  'MOD_DELIVERY',
  'MOD_INVENTORY',
  'MOD_PROCUREMENT',
  'MOD_ACCOUNTING',
] as const;
export const ModuleCodeSchema = z.enum(MODULE_CODES);
export type ModuleCode = z.output<typeof ModuleCodeSchema>;

export interface ModuleDef {
  readonly kind: 'core' | 'optional';
  /** `false` = Fase 2–3, tercatat tapi belum bisa diaktifkan. */
  readonly available: boolean;
  /** Skema `outlet_module.config` (bawaan `{}`). */
  readonly configSchema: z.ZodType;
}

const EMPTY = z.strictObject({});
const core: ModuleDef = { kind: 'core', available: true, configSchema: EMPTY };
const optional = (available: boolean): ModuleDef => ({
  kind: 'optional',
  available,
  configSchema: EMPTY,
});

export const MODULES: Readonly<Record<ModuleCode, ModuleDef>> = {
  CORE_IAM: core,
  CORE_CATALOG: core,
  CORE_POS: core,
  CORE_SHIFT: core,
  CORE_DEVICE: core,
  CORE_REPORT: core,
  MOD_TABLE_QR: optional(true),
  MOD_KDS: optional(true),
  MOD_CRM: optional(false),
  MOD_DELIVERY: optional(false),
  MOD_INVENTORY: optional(false),
  MOD_PROCUREMENT: optional(false),
  MOD_ACCOUNTING: optional(false),
};

export const isCoreModule = (code: ModuleCode): boolean => MODULES[code].kind === 'core';
/** Modul opsional yang bisa diaktifkan (urutan `MODULE_CODES`). */
export const AVAILABLE_OPTIONAL_MODULES = MODULE_CODES.filter(
  (c) => MODULES[c].kind === 'optional' && MODULES[c].available,
);
export const moduleConfigSchema = (code: ModuleCode): z.ZodType => MODULES[code].configSchema;

/**
 * `requires` → butuh aktif (keras); `listens` ⇢ mendengar bila aktif (lunak); `core` = izin facade antar modul inti
 * (tidak memengaruhi aktivasi); `reads_view` = core-report membaca view `reporting.*`.
 */
export type EdgeKind = 'requires' | 'listens' | 'core' | 'reads_view';
export interface ModuleEdge {
  readonly from: ModuleCode;
  readonly to: ModuleCode;
  readonly kind: EdgeKind;
}
const e = (from: ModuleCode, kind: EdgeKind, ...to: ModuleCode[]): ModuleEdge[] =>
  to.map((t) => ({ from, to: t, kind }));

export const EDGES: readonly ModuleEdge[] = [
  ...e('CORE_CATALOG', 'core', 'CORE_IAM'),
  ...e('CORE_POS', 'core', 'CORE_IAM', 'CORE_CATALOG', 'CORE_SHIFT', 'CORE_DEVICE'),
  ...e('CORE_SHIFT', 'core', 'CORE_IAM', 'CORE_DEVICE'),
  ...e('CORE_DEVICE', 'core', 'CORE_IAM'),
  ...e('CORE_REPORT', 'reads_view', 'CORE_POS', 'CORE_SHIFT'),
  ...e('MOD_TABLE_QR', 'requires', 'CORE_POS'),
  ...e('MOD_KDS', 'requires', 'CORE_POS', 'CORE_DEVICE'),
  ...e('MOD_CRM', 'requires', 'CORE_POS'),
  ...e('MOD_DELIVERY', 'requires', 'CORE_POS'),
  ...e('MOD_INVENTORY', 'requires', 'CORE_CATALOG'),
  ...e('MOD_PROCUREMENT', 'requires', 'MOD_INVENTORY'),
  ...e('MOD_ACCOUNTING', 'requires', 'CORE_POS', 'MOD_INVENTORY'),
  ...e('MOD_ACCOUNTING', 'listens', 'MOD_PROCUREMENT'),
];

/** Pemancar event = `platform` atau folder modul (`core-pos` ↔ `CORE_POS`). */
export function moduleOfEmitter(emitter: string): ModuleCode | 'platform' {
  if (emitter === 'platform') return 'platform';
  return ModuleCodeSchema.parse(emitter.toUpperCase().replaceAll('-', '_'));
}

/** Entri katalog event yang diperiksa (`EVENT_REGISTRY`). */
export interface CatalogEntry {
  readonly type: string;
  readonly version: number;
  readonly emitter: string;
  readonly listeners: readonly ModuleCode[];
}

const show = (x: ModuleEdge) => `${x.from} -[${x.kind}]-> ${x.to}`;

/**
 * Pelanggaran matrix + katalog (kosong = sah): (a) graf gabungan bersiklus; (b) pendengar tanpa tepi ke pemancar;
 * (c) modul inti bertepi ke modul opsional; (d) `requires` dari modul tersedia ke modul `available: false`.
 */
export function validateMatrix(
  modules: Readonly<Record<ModuleCode, ModuleDef>>,
  edges: readonly ModuleEdge[],
  catalog: Iterable<CatalogEntry> = [],
): string[] {
  const errors: string[] = [];
  for (const x of edges) {
    if (modules[x.from].kind === 'core' && modules[x.to].kind === 'optional')
      errors.push(`modul inti bertepi ke modul opsional: ${show(x)}`);
    if (x.kind === 'requires' && modules[x.from].available && !modules[x.to].available)
      errors.push(`requires ke modul belum tersedia: ${show(x)}`);
  }
  const out = new Map<ModuleCode, ModuleEdge[]>();
  for (const x of edges) out.set(x.from, [...(out.get(x.from) ?? []), x]);
  const state = new Map<ModuleCode, 'open' | 'done'>();
  const visit = (m: ModuleCode, path: ModuleEdge[]): void => {
    if (state.get(m) === 'done') return;
    state.set(m, 'open');
    for (const x of out.get(m) ?? []) {
      if (state.get(x.to) === 'open') {
        const start = path.findIndex((p) => p.from === x.to);
        errors.push(`siklus: ${[...path.slice(Math.max(start, 0)), x].map(show).join(', ')}`);
      } else visit(x.to, [...path, x]);
    }
    state.set(m, 'done');
  };
  for (const m of MODULE_CODES) visit(m, []);
  for (const ev of catalog) {
    const from = moduleOfEmitter(ev.emitter);
    for (const l of ev.listeners) {
      if (from === 'platform' || l === from) continue;
      if (!edges.some((x) => x.from === l && x.to === from))
        errors.push(`${l} mendengar ${ev.type}@${String(ev.version)} tanpa tepi ${l} -> ${from}`);
    }
  }
  return errors;
}

/** Aktivasi / penonaktifan modul opsional di outlet (pemancar `platform`, ditulis PLATFORM-010). */
export const OUTLET_MODULE_ENABLED = { type: 'OutletModuleEnabled', version: 1 } as const;
export const OUTLET_MODULE_DISABLED = { type: 'OutletModuleDisabled', version: 1 } as const;
export const OutletModuleChangedV1Schema = z.object({
  outletId: z.uuid(),
  module: ModuleCodeSchema,
});
export const OutletModuleEnabledV1Schema = OutletModuleChangedV1Schema;
export const OutletModuleDisabledV1Schema = OutletModuleChangedV1Schema;

/** `GET /outlets/:outletId/modules`: modul opsional yang tersedia, untuk menyembunyikan UI modul nonaktif. */
export const OutletModulesResponseSchema = z.object({
  modules: z.array(
    z.object({
      code: ModuleCodeSchema,
      enabled: z.boolean(),
      config: z.record(z.string(), z.unknown()),
    }),
  ),
});
export type OutletModulesResponse = z.output<typeof OutletModulesResponseSchema>;
