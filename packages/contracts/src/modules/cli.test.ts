import { describe, expect, it } from 'vitest';

import { EVENT_REGISTRY } from '../events/registry.js';
import { ModuleListArgsSchema, ModuleToggleArgsSchema, ModuleToggleResultSchema } from './cli.js';

describe('kontrak CLI module:* (PLATFORM-010)', () => {
  it('argumen dinormalkan; tenant_id/kunci asing, kode salah, dan note kosong ditolak', () => {
    expect(
      ModuleToggleArgsSchema.parse({
        tenantCode: ' kopa ',
        outletCode: 'snp',
        module: 'MOD_KDS',
        note: ' minta owner ',
      }),
    ).toEqual({ tenantCode: 'KOPA', outletCode: 'SNP', module: 'MOD_KDS', note: 'minta owner' });
    const base = { tenantCode: 'KOPA', outletCode: 'SNP', module: 'MOD_KDS', note: 'x' };
    for (const bad of [
      { ...base, note: ' ' },
      { ...base, note: 'x'.repeat(201) },
      { ...base, note: `ok${String.fromCharCode(0x00)}x` },
      { ...base, note: `${String.fromCharCode(0x1b)}@ok` },
      { ...base, note: 'baris1\nbaris2' },
      { ...base, note: 'tab\tok' },
      { ...base, module: 'MOD_X' },
      { ...base, outletCode: "SNP' OR 1=1" },
      { ...base, tenantId: '0190c6b1-0000-7000-8000-000000000000' },
    ])
      expect(ModuleToggleArgsSchema.safeParse(bad).success).toBe(false);
    expect(ModuleListArgsSchema.parse({ tenantCode: 'kopa' })).toEqual({ tenantCode: 'KOPA' });
  });

  it('hasil: ok wajib changed+enabled; ditolak hanya kode terdaftar', () => {
    expect(ModuleToggleResultSchema.safeParse({ ok: true, changed: true }).success).toBe(false);
    expect(
      ModuleToggleResultSchema.safeParse({ ok: true, changed: false, enabled: false }).success,
    ).toBe(true);
    expect(ModuleToggleResultSchema.safeParse({ ok: false, code: 'MODULE_INACTIVE' }).success).toBe(
      false,
    );
  });

  it('OutletModuleEnabled/Disabled ke SSE outlet: ref ID saja, tanpa config', () => {
    const payload = { outletId: '0190c6b1-0000-7000-8000-00000000a100', module: 'MOD_KDS' };
    for (const k of ['OutletModuleEnabled@1', 'OutletModuleDisabled@1'])
      expect(EVENT_REGISTRY.get(k)?.sse?.({ ...payload, config: { a: 1 } })).toEqual({
        outletId: payload.outletId,
      });
  });
});
