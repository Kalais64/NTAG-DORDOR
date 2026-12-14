/**
 * Katalog action audit (PLATFORM-011): satu sumber. Menambah action = bagian AC story pemiliknya.
 * `writer: 'sys_fn'` = ditulis fungsi SECURITY DEFINER di SQL (ADR-002), ditolak `audit.record`.
 */
export interface AuditActionSpec {
  readonly entityType: string;
  readonly requiresReason: boolean;
  readonly requiresBefore: boolean;
  readonly requiresAfter: boolean;
  readonly writer: 'app' | 'sys_fn';
}

export const AUDIT_ACTIONS = {
  /** CORE_IAM-001: PIN dikunci setelah batas salah PIN (BR-01-9). */
  'auth.pin_locked': {
    entityType: 'iam.user',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_IAM-002: PIN diblokir (gagal beruntun mencapai batas). entity = staf target; pelaku = perangkat (konteks
   * token perangkat, staf belum terautentikasi).
   */
  'auth.pin_blocked': {
    entityType: 'iam.user',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_IAM-002: buka kunci/blokir PIN oleh pemegang `iam.pin.unlock` (ok/rejected). Pelaku = pembuka, entity = staf
   * target, `before` = status PIN, `reason` wajib. `rejected` = hierarki peran (`after.rejectCode: ROLE_HIERARCHY`,
   * PIN tidak berubah).
   */
  'auth.pin_unlocked': {
    entityType: 'iam.user',
    requiresReason: true,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_IAM-002: login PIN di perangkat ditunda (throttle perangkat). Pelaku = perangkat (`actor_device_id`, konteks
   * token perangkat); entity = baris `iam.pin_device_throttle` perangkat itu (`entity_id` = `id` baris, tetap per perangkat).
   */
  'auth.pin_device_throttled': {
    entityType: 'iam.pin_device_throttle',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /** PLATFORM-005: pakai ulang refresh token → family dicabut. Pelaku = perangkat pengirim; entity = pemilik sesi. */
  'auth.refresh_reuse': {
    entityType: 'iam.user',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /** PLATFORM-005: sesi PIN dicabut server saat refresh (staf nonaktif / dicabut dari outlet). */
  'auth.session_revoked': {
    entityType: 'iam.user',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /** PLATFORM-004: `platform.provision_tenant` (0005_provision_tenant_fn.sql). */
  'tenant.provision': {
    entityType: 'tenant',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'sys_fn',
  },
  /** CORE_IAM-004: `CoreIam.createOutlet` (ok/rejected), `reason` = note CLI. */
  'outlet.create': {
    entityType: 'iam.outlet',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_IAM-002: CLI `roles:sync` menambah izin bawaan ke peran sistem tenant yang ada; satu entri per tenant hanya
   * bila ada pasangan baru. Pelaku = operator (`platform-cli`), `after.added` = pasangan (peran, izin), `reason` = note.
   */
  'iam.role_defaults_synced': {
    entityType: 'tenant',
    requiresReason: true,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * PLATFORM-010: CLI `module:enable` / `module:disable` (ok, ok tanpa perubahan, rejected). `before`/`after`
   * `{module, enabled}` (+`outletCode`, `rejectCode`), `reason` = note, `outlet_id` = outlet target.
   */
  'module.enable': {
    entityType: 'platform.outlet_module',
    requiresReason: true,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  'module.disable': {
    entityType: 'platform.outlet_module',
    requiresReason: true,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /** CORE_IAM-004: `platform.resolve_tenant_code` (0008); tidak ditemukan → `tenant_id` UUID nol. */
  'tenant.resolve': {
    entityType: 'tenant',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'sys_fn',
  },
  /** CORE_IAM-005: akun backoffice dikunci setelah batas salah sandi; `tenant_id` UUID nol (0025 `account_login_lock_`). */
  'auth.password_locked': {
    entityType: 'account',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'sys_fn',
  },
  /** CORE_IAM-005: sesi backoffice terbit (login/select-tenant) di tenant konteks `forLogin`; entity = user. */
  'auth.backoffice_login': {
    entityType: 'iam.user',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_IAM-009: Owner mengubah profil outlet & teks struk; `before`/`after` = kolom profil + jadwal jam tutup
   * (`dayCutoff`, `dayCutoffNext {value, from}`). Isi sama → tanpa audit.
   */
  'iam.outlet.update': {
    entityType: 'iam.outlet',
    requiresReason: false,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /** CORE_IAM-007: tambah staf; `after` = nama, peran, outlet, `pinSet` (PIN/hash tidak pernah diaudit). */
  'iam.staff.create': {
    entityType: 'iam.user',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /** CORE_IAM-007: ubah staf; `before`/`after` = field yang berubah saja (nama, peran, outlet, status). */
  'iam.staff.update': {
    entityType: 'iam.user',
    requiresReason: false,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /** CORE_IAM-007: atur/reset PIN staf; `before`/`after` = status PIN + jumlah sesi `pos_pin` dicabut (tanpa PIN/hash). */
  'iam.pin.reset': {
    entityType: 'iam.user',
    requiresReason: false,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /** CORE_IAM-007/G1-8 (BR-01-2): evaluator `activateOutletIfReady` membuat outlet `setup → active`; `after.trigger`. */
  'outlet.activate': {
    entityType: 'iam.outlet',
    requiresReason: false,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /** CORE_SHIFT-002: Owner mengubah setelan shift & kas outlet; `before`/`after` = setelan lengkap (Rupiah angka). */
  'shift.settings.update': {
    entityType: 'shift.outlet_shift_settings',
    requiresReason: false,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_CATALOG-003 (BR-02-4) lewat `ModifierWriter`: grup/opsi baru (tanpa `before`) atau berubah; `before`/`after` =
   * baris (nama, min/maks/kuantitas, harga Rupiah angka, default, urutan, status). Isi sama → tanpa audit.
   */
  'catalog.modifier_group.update': {
    entityType: 'catalog.modifier_group',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  'catalog.modifier_option.update': {
    entityType: 'catalog.modifier_option',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  'catalog.modifier_option.archive': {
    entityType: 'catalog.modifier_option',
    requiresReason: false,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /** CORE_CATALOG-003: daftar grup modifier produk diganti; entity = produk, `before`/`after` `{groups: code[]}` urut tampil. */
  'catalog.product_modifier_group.update': {
    entityType: 'catalog.product',
    requiresReason: false,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_CATALOG-002 (BR-02-4, BR-02-13): ringkasan satu impor CSV yang menerapkan perubahan; entity = file (`entityId` =
   * SHA-256 isi file), `after` = `{file, created, updated, archived, unchanged, sha256}`. `dryRun`/tanpa perubahan → tanpa audit.
   */
  'catalog.import': {
    entityType: 'catalog.import',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_CATALOG-002 (BR-02-4): varian baru (tanpa `before`) atau berubah nama/harga lewat impor `menu.csv`; `before`/`after`
   * = `{sku, name, basePrice (Rupiah angka), status}`.
   */
  'catalog.variant.update': {
    entityType: 'catalog.variant',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_POS-005: setelan pajak & SC outlet diubah dari backoffice (versi naik). `before`/`after` = seluruh setelan +
   * `version`; entity = baris `outlet_tax_settings`, `outlet_id` = outlet path. Isi sama → tanpa audit.
   */
  'pos.tax_settings.update': {
    entityType: 'pos.outlet_tax_settings',
    requiresReason: false,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_POS-006: metode bayar outlet diubah dari backoffice. `before`/`after` = `{code, isActive, requiresReference,
   * label}`; entity = baris `outlet_payment_method`, `outlet_id` = outlet path. Isi sama → tanpa audit.
   */
  'pos.payment_method.update': {
    entityType: 'pos.outlet_payment_method',
    requiresReason: false,
    requiresBefore: true,
    requiresAfter: true,
    writer: 'app',
  },
  /**
   * CORE_IAM-006: `platform.account_change_password` (0031), setiap panggilan (ok / rejected `STALE`). Mode wajib →
   * `tenant_id` UUID nol; mode sukarela → tenant sesi, aktor = user sesi. `after` = `{mode, tokenVersion}`.
   */
  'account.password_change': {
    entityType: 'account',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'sys_fn',
  },
  /**
   * CORE_IAM-008: reset kata sandi oleh operator (`account:reset-password`, fungsi `account_reset_password`). Tenant
   * konteks, `actor_label = platform-cli`, `reason` = `--note`. `after` = `{userId, tokenVersion, multiTenant}` (ok) atau
   * `{rejectCode, otherTenantCount?}` (rejected; entity UUID nol bila NOT_FOUND/RATE_LIMITED); `otherTenantCount` juga
   * pada ok multi-tenant. Tanpa sandi/hash.
   */
  'account.password_reset': {
    entityType: 'account',
    requiresReason: true,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'sys_fn',
  },
  /**
   * PLATFORM-012: `platform.purge_auth_sessions` (0035), satu baris per tenant yang baris sesinya terhapus.
   * `actor_label = job:purge-auth`, `outlet_id` kosong, `after = {deleted, run_id}`.
   */
  'auth_session.purge': {
    entityType: 'tenant',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'sys_fn',
  },
} as const satisfies Record<string, AuditActionSpec>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;
/** Action yang boleh ditulis lewat `audit.record` (writer `app`). */
export type AppAuditAction = {
  [K in AuditAction]: (typeof AUDIT_ACTIONS)[K]['writer'] extends 'app' ? K : never;
}[AuditAction];

export function auditActionSpec(action: string): AuditActionSpec | undefined {
  return Object.hasOwn(AUDIT_ACTIONS, action)
    ? (AUDIT_ACTIONS as Record<string, AuditActionSpec>)[action]
    : undefined;
}
