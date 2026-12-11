import { Inject, Injectable } from '@nestjs/common';
import { PERMISSION, paymentMethodAcceptsReference } from '@seduhin/contracts';
import type {
  OutletPaymentMethod,
  PaymentMethodsResponse,
  UpdatePaymentMethodRequest,
} from '@seduhin/contracts';

import { audit } from '../../../platform/audit/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { CoreIam } from '../../core-iam/index.js';
import { PaymentMethodRepository } from '../infra/payment-method.repository.js';
import type { PaymentMethodChange } from '../infra/payment-method.repository.js';

const changeOf = (m: PaymentMethodChange): PaymentMethodChange => ({
  isActive: m.isActive,
  requiresReference: m.requiresReference,
  label: m.label,
});

/**
 * Setelan metode bayar outlet dari backoffice (CORE_POS-006, BP-01.S3). Outlet = `ResolvedOutlet` (izin per outlet sudah
 * dicek `@PermissionScope`), dijalankan di transaksi `withTenant` pemanggil. Tanpa event outbox: POS mengambil daftar
 * metode lewat snapshot (ADR-003 #2).
 */
@Injectable()
export class OutletPaymentMethodsService {
  constructor(@Inject(PaymentMethodRepository) private readonly repo: PaymentMethodRepository) {}

  /** `canEdit` = memegang `pos.settings.manage` di outlet ini (dibaca ulang, tanpa cache). */
  async list(tx: Tx, userId: string, outletId: string): Promise<PaymentMethodsResponse> {
    const methods = await this.repo.list(tx, outletId);
    const canEdit = await CoreIam.hasPermission(tx, userId, outletId, PERMISSION.posSettingsManage);
    return { methods, canEdit };
  }

  /**
   * Kunci baris → aturan tunai (422) → isi sama = 200 tanpa tulisan; selain itu update + audit before/after, satu
   * transaksi. Metode tak terlihat di outlet ini (outlet/tenant lain, `qris_dynamic`) → 404.
   */
  async update(
    tx: Tx,
    outletId: string,
    methodId: string,
    req: UpdatePaymentMethodRequest,
  ): Promise<OutletPaymentMethod> {
    const current = await this.repo.lockOne(tx, outletId, methodId);
    if (!current) throw new ApiException('NOT_FOUND', 'Metode bayar tidak ditemukan');
    if (current.kind === 'cash' && req.isActive === false)
      throw new ApiException('CASH_ALWAYS_ACTIVE', 'Tunai selalu aktif untuk mode offline');
    if (req.requiresReference !== undefined && !paymentMethodAcceptsReference(current.kind))
      throw new ApiException('NOT_APPLICABLE', 'Tunai tidak memakai nomor referensi');

    const before = changeOf(current);
    const after: PaymentMethodChange = {
      isActive: req.isActive ?? before.isActive,
      requiresReference: req.requiresReference ?? before.requiresReference,
      label: req.label ?? before.label,
    };
    if (
      after.isActive === before.isActive &&
      after.requiresReference === before.requiresReference &&
      after.label === before.label
    )
      return current;

    await this.repo.update(tx, outletId, methodId, after);
    await audit.record(
      tx,
      {
        action: 'pos.payment_method.update',
        entityType: 'pos.outlet_payment_method',
        entityId: methodId,
        before: { code: current.code, ...before },
        after: { code: current.code, ...after },
      },
      { outletId },
    );
    return { ...current, ...after };
  }
}
