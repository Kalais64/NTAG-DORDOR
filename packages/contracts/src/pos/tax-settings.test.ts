// CORE_POS-005: kontrak GET/PUT setelan pajak outlet + event `TaxSettingsChanged@1` (relay SSE saja).
import { describe, expect, it } from 'vitest';

import { ApiErrorSchema } from '../common/http.js';
import { EVENT_REGISTRY } from '../events/registry.js';
import { E1_IDS } from '../fixtures/e1.js';
import { TaxSettingsChangedV1Schema } from './events.js';
import {
  DEFAULT_OUTLET_TAX_SETTINGS,
  TaxSettingsConflictSchema,
  TaxSettingsResponseSchema,
  UpdateTaxSettingsRequestSchema,
} from './tax-settings.js';

const settings = { ...DEFAULT_OUTLET_TAX_SETTINGS };
const put = (over: object) =>
  UpdateTaxSettingsRequestSchema.safeParse({ settings, version: 1, ...over });

describe('kontrak setelan pajak (CORE_POS-005)', () => {
  it('PUT: seluruh setelan + version ≥ 1, strict (outletId/tenantId/field asing ditolak)', () => {
    expect(put({}).success).toBe(true);
    expect(put({ version: 0 }).success).toBe(false);
    expect(put({ version: 1.5 }).success).toBe(false);
    expect(put({ outletId: E1_IDS.outlet.A_SNP }).success).toBe(false);
    expect(put({ settings: { ...settings, extra: true } }).success).toBe(false);
    const partial = Object.fromEntries(Object.entries(settings).filter(([k]) => k !== 'taxBp'));
    expect(put({ settings: partial }).success).toBe(false);
  });

  it('rentang BR-01-7: PB1 0–1000 bp, SC 0–10000 bp, pembulatan 100/500/1000', () => {
    expect(put({ settings: { ...settings, taxBp: 1100 } }).success).toBe(false);
    expect(put({ settings: { ...settings, scBp: 10_001 } }).success).toBe(false);
    expect(put({ settings: { ...settings, cashRoundingUnit: 200 } }).success).toBe(false);
    expect(put({ settings: { ...settings, taxBp: 0, scBp: 10_000 } }).success).toBe(true);
  });

  it('GET membawa canEdit; 409 VERSION_CONFLICT lolos ApiErrorSchema dan skema spesifik', () => {
    expect(TaxSettingsResponseSchema.parse({ settings, version: 3, canEdit: false }).canEdit).toBe(
      false,
    );
    const body = {
      code: 'VERSION_CONFLICT',
      message: 'x',
      details: { current: { settings, version: 2 } },
    };
    expect(ApiErrorSchema.parse(body)).toEqual(body);
    expect(TaxSettingsConflictSchema.parse(body).details.current.version).toBe(2);
  });

  it('TaxSettingsChanged@1: emitter core-pos, tanpa pendengar, SSE ref {outletId} saja', () => {
    const def = EVENT_REGISTRY.get('TaxSettingsChanged@1');
    expect(def?.emitter).toBe('core-pos');
    expect(def?.listeners).toEqual([]);
    const payload = TaxSettingsChangedV1Schema.parse({ outletId: E1_IDS.outlet.A_KMG, version: 2 });
    expect(def?.sse?.(payload)).toEqual({ outletId: E1_IDS.outlet.A_KMG });
    expect(TaxSettingsChangedV1Schema.safeParse({ outletId: 'x', version: 2 }).success).toBe(false);
  });
});
