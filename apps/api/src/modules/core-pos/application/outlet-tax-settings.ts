import { Inject, Injectable } from '@nestjs/common';
import { PERMISSION, TAX_SETTINGS_CHANGED } from '@seduhin/contracts';
import type {
  OutletTaxSettings,
  TaxSettingsResponse,
  TaxSettingsState,
  UpdateTaxSettingsRequest,
} from '@seduhin/contracts';

import { audit } from '../../../platform/audit/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { outbox } from '../../../platform/outbox/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { CoreIam } from '../../core-iam/index.js';
import { TaxSettingsRepository } from '../infra/tax-settings.repository.js';
import type { StoredTaxSettings } from '../infra/tax-settings.repository.js';

const KEYS = [
  'priceIncludesTax',
  'taxBp',
  'scBp',
  'scBase',
  'taxOnServiceCharge',
  'cashRoundingMode',
  'cashRoundingUnit',
] as const satisfies readonly (keyof OutletTaxSettings)[];

/** Isi setelan saja (tanpa `id`/`version`), urutan kunci tetap: bentuk riwayat, audit, dan respons. */
const settingsOf = (s: OutletTaxSettings): OutletTaxSettings =>
  Object.fromEntries(KEYS.map((k) => [k, s[k]])) as OutletTaxSettings;
const stateOf = (s: StoredTaxSettings): TaxSettingsState => ({
  settings: settingsOf(s),
  version: s.version,
});

/**
 * Setelan pajak & SC outlet dari backoffice (CORE_POS-005, BP-01.S3). Outlet = `ResolvedOutlet` (izin per outlet
 * sudah dicek `@PermissionScope`), dijalankan di transaksi `withTenant` pemanggil.
 */
@Injectable()
export class OutletTaxSettingsService {
  constructor(@Inject(TaxSettingsRepository) private readonly repo: TaxSettingsRepository) {}

  /** `canEdit` = memegang `pos.settings.manage` di outlet ini (dibaca ulang, tanpa cache). */
  async get(tx: Tx, userId: string, outletId: string): Promise<TaxSettingsResponse> {
    const current = await this.repo.current(tx, outletId, 'none');
    const canEdit = await CoreIam.hasPermission(tx, userId, outletId, PERMISSION.posSettingsManage);
    return { ...stateOf(current), canEdit };
  }

  /**
   * Kunci baris (PUT paralel diserialkan) → versi beda → 409 `VERSION_CONFLICT {current}`; isi sama → 200 tanpa
   * tulisan; selain itu `UPDATE … WHERE version = ?` (versi+1) + riwayat versi lama + audit + outbox, satu transaksi.
   */
  async update(tx: Tx, outletId: string, req: UpdateTaxSettingsRequest): Promise<TaxSettingsState> {
    const before = await this.repo.current(tx, outletId, 'update');
    const conflict = () =>
      new ApiException('VERSION_CONFLICT', 'Setelan pajak diubah orang lain, muat ulang', {
        current: stateOf(before),
      });
    if (req.version !== before.version) throw conflict();
    const next = settingsOf(req.settings);
    const old = settingsOf(before);
    if (KEYS.every((k) => next[k] === old[k])) return stateOf(before);

    const version = await this.repo.updateIfVersion(tx, outletId, before.version, next);
    if (version === undefined) throw conflict(); // tidak terjadi selama baris dikunci; pagar terakhir
    await this.repo.appendHistory(tx, outletId, before.version, old);
    await audit.record(
      tx,
      {
        action: 'pos.tax_settings.update',
        entityType: 'pos.outlet_tax_settings',
        entityId: before.id,
        before: { ...old, version: before.version },
        after: { ...next, version },
      },
      { outletId },
    );
    await outbox.add(tx, { ...TAX_SETTINGS_CHANGED, payload: { outletId, version } }, { outletId });
    return { settings: next, version };
  }
}
