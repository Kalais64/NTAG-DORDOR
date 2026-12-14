import { Inject, Injectable } from '@nestjs/common';
import { PERMISSION, isWeakPin } from '@seduhin/contracts';
import type {
  CreateStaffRequest,
  Staff,
  StaffOutlets,
  SystemRoleCode,
  UpdateStaffRequest,
} from '@seduhin/contracts';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

import { audit } from '../../../platform/audit/index.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import { hashArgon2id } from '../../../platform/crypto/argon2id.js';
import { uuidv7 } from '../../../platform/db/uuidv7.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { canActOn, isOwnerRole } from '../domain/role-hierarchy.js';
import { outlet, role, user, userOutletRole } from '../infra/schema.js';
import { lockFamilies, revokeFamily } from '../infra/session-families.js';
import { activateOutletsIfReady } from './outlet-activation.js';
import { hasAllTenantWide, permittedOutlets, roleGrants } from './permissions.js';
import { pinStatusOf } from './staff-directory.js';

type UserRow = typeof user.$inferSelect;
interface Assign {
  outletId: string | null;
  roleId: string;
  code: string;
  isSystem: boolean;
}

const forbid = (): never => {
  throw new ApiException('FORBIDDEN', 'Di luar wewenang Anda');
};
/** Kanonisasi penugasan outlet: `'all'` tetap `'all'`, array diurutkan + unik (audit & simpan deterministik). */
export function canonicalOutlets(o: StaffOutlets): StaffOutlets {
  return o === 'all' ? 'all' : [...new Set(o)].sort();
}
const outletsOf = (a: readonly Assign[]): StaffOutlets =>
  a.some((x) => x.outletId === null) ? 'all' : [...new Set(a.map((x) => x.outletId ?? ''))].sort();
const involved = (o: StaffOutlets | undefined): (string | null)[] => {
  if (o === undefined) return [];
  const c = canonicalOutlets(o);
  return c === 'all' ? [null] : [...c];
};
const sameOutlets = (a: StaffOutlets, b: StaffOutlets) =>
  JSON.stringify(canonicalOutlets(a)) === JSON.stringify(canonicalOutlets(b));

/** Pelanggaran indeks unik nama staf aktif (0033) → 409 `NAME_TAKEN`; galat lain diteruskan. */
async function nameUnique<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    for (let e: unknown = err; typeof e === 'object' && e !== null; e = (e as Error).cause) {
      const pg = e as { code?: unknown; constraint?: unknown };
      if (pg.code === '23505' && pg.constraint === 'user_active_name_uq')
        throw new ApiException('NAME_TAKEN', 'Nama tampilan sudah dipakai staf aktif');
    }
    throw err;
  }
}

/**
 * Kelola staf backoffice (CORE_IAM-007). Route `@PermissionScope({scope:'any_outlet'})`; di sini sasaran dipersempit ke
 * `P` = outlet tempat aktor memegang `iam.staff.manage`. Tulis: outlet lama DAN baru ⊆ `P` (`'all'` hanya Owner
 * tenant-wide aktif tanpa override via `hasAllTenantWide`, CORE_IAM-010), setiap peran aktor pemegang izin `canActOn`
 * peran lama + baru target (Owner boleh Owner). Urutan kunci: baris target (`FOR NO KEY UPDATE`: insert sesi refresh
 * paralel butuh KEY SHARE FK ke baris ini, jadi `FOR UPDATE` = deadlock dengan refresh yang memegang kunci family) →
 * `iam.owner-guard` (BR-01-5) → family sesi terurut `family_id`.
 */
@Injectable()
export class StaffAdmin {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  list(p: BackofficePrincipal): Promise<Staff[]> {
    return this.db.withTenant(p.ctx, async (tx) => {
      const scope = await this.scope(tx, p);
      const users = await tx.select().from(user).orderBy(asc(user.displayName), asc(user.id));
      const assigns = await this.assignments(tx);
      const seen = (a: Assign[]) =>
        a.some((x) => x.outletId === null || scope.includes(x.outletId));
      return users
        .filter((u) => seen(assigns.get(u.id) ?? []))
        .map((u) => this.toStaff(u, assigns.get(u.id) ?? []));
    });
  }

  async create(p: BackofficePrincipal, body: CreateStaffRequest): Promise<Staff> {
    const pinHash = body.pin === undefined ? null : await this.hashPin(body.pin);
    const outlets = canonicalOutlets(body.outlets);
    return this.db.withTenant(p.ctx, async (tx) => {
      const scope = await this.scope(tx, p);
      const roleId = await this.systemRole(tx, body.roleCode);
      await this.assertOutlets(tx, outlets);
      await this.authorize(tx, p, scope, involved(outlets), [roleId]);
      const id = uuidv7();
      const { displayName } = body;
      await nameUnique(() =>
        tx.insert(user).values({ id, tenantId: p.tenantId, displayName, pinHash }),
      );
      await this.assign(tx, p.tenantId, id, roleId, outlets);
      await audit.record(tx, {
        action: 'iam.staff.create',
        entityType: 'iam.user',
        entityId: id,
        after: {
          displayName,
          roleCode: body.roleCode,
          outlets,
          pinSet: pinHash !== null,
        },
      });
      await activateOutletsIfReady(tx, outlets, 'iam.staff.create');
      return this.view(tx, id);
    });
  }

  update(p: BackofficePrincipal, id: string, body: UpdateStaffRequest): Promise<Staff> {
    const self = id === p.userId;
    if (self && (body.roleCode ?? body.outlets ?? body.status) !== undefined)
      throw new ApiException(
        'SELF_CHANGE_FORBIDDEN',
        'Peran, outlet, dan status sendiri tidak bisa diubah',
      );
    return this.db.withTenant(p.ctx, async (tx) => {
      const scope = await this.scope(tx, p);
      const t = await this.lockTarget(tx, id);
      const old = (await this.assignments(tx, id)).get(id) ?? [];
      const oldOutlets = outletsOf(old);
      const nextOutlets = body.outlets === undefined ? undefined : canonicalOutlets(body.outlets);
      const newRoleId = body.roleCode ? await this.systemRole(tx, body.roleCode) : undefined;
      if (nextOutlets !== undefined) await this.assertOutlets(tx, nextOutlets);
      const oldRoleIds = old.map((a) => a.roleId);
      if (!self) {
        const outlets = [...old.map((a) => a.outletId), ...involved(nextOutlets)];
        await this.authorize(
          tx,
          p,
          scope,
          outlets,
          [...oldRoleIds, ...(newRoleId ? [newRoleId] : [])],
          old.length === 0,
        );
      }
      const roleId = newRoleId ?? oldRoleIds[0];
      const outlets = nextOutlets ?? oldOutlets;
      const reassign =
        (newRoleId !== undefined && oldRoleIds.some((r) => r !== newRoleId)) ||
        (nextOutlets !== undefined && !sameOutlets(nextOutlets, oldOutlets));
      const status = body.status ?? t.status;
      const wasTenantWideOwner =
        t.status === 'active' && old.some((a) => isOwnerRole(a) && a.outletId === null);
      const stillTenantWideOwner =
        status === 'active' && (body.roleCode ?? 'owner') === 'owner' && outlets === 'all';
      if (wasTenantWideOwner && !stillTenantWideOwner)
        await this.lastOwnerGuard(tx, p.tenantId, id);

      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const diff = (k: string, b: unknown, a: unknown) => {
        if (JSON.stringify(b) !== JSON.stringify(a)) [before[k], after[k]] = [b, a];
      };
      diff('displayName', t.displayName, body.displayName ?? t.displayName);
      diff('roleCode', old[0]?.code, body.roleCode ?? old[0]?.code);
      if (reassign) diff('outlets', oldOutlets, outlets);
      diff('status', t.status, status);
      if (Object.keys(after).length === 0) return this.view(tx, id);

      if (status === 'disabled' && t.status === 'active')
        after.revokedSessions = await this.revokeSessions(tx, p.tenantId, id);
      await nameUnique(() =>
        tx
          .update(user)
          .set({ displayName: body.displayName ?? t.displayName, status, updatedAt: sql`now()` })
          .where(eq(user.id, id)),
      );
      if (reassign && roleId !== undefined) {
        await tx.delete(userOutletRole).where(eq(userOutletRole.userId, id));
        await this.assign(tx, p.tenantId, id, roleId, outlets);
      }
      await audit.record(tx, {
        action: 'iam.staff.update',
        entityType: 'iam.user',
        entityId: id,
        before,
        after,
      });
      if (status === 'active') await activateOutletsIfReady(tx, outlets, 'iam.staff.update');
      return this.view(tx, id);
    });
  }

  /** Atur/reset PIN: 5 kolom PIN dikosongkan + semua sesi `pos_pin` staf dicabut (transaksi sama). */
  async setPin(p: BackofficePrincipal, id: string, pin: string): Promise<void> {
    const pinHash = await this.hashPin(pin);
    const now = this.clock.now();
    await this.db.withTenant(p.ctx, async (tx) => {
      const scope = await this.scope(tx, p);
      const t = await this.lockTarget(tx, id);
      const old = (await this.assignments(tx, id)).get(id) ?? [];
      if (id !== p.userId)
        await this.authorize(
          tx,
          p,
          scope,
          old.map((a) => a.outletId),
          old.map((a) => a.roleId),
          old.length === 0,
        );
      const revokedSessions = await this.revokeSessions(tx, p.tenantId, id, 'pos_pin');
      await tx
        .update(user)
        .set({
          pinHash,
          pinFailedCount: 0,
          pinLockedUntil: null,
          pinConsecutiveFailures: 0,
          pinBlockedAt: null,
          pinResetRequired: false,
          updatedAt: sql`now()`,
        })
        .where(eq(user.id, id));
      await audit.record(tx, {
        action: 'iam.pin.reset',
        entityType: 'iam.user',
        entityId: id,
        before: { pinSet: t.pinHash !== null, pinStatus: this.pinStatus(t, now) },
        after: { pinSet: true, pinStatus: 'normal', revokedSessions },
      });
      if (t.status === 'active') await activateOutletsIfReady(tx, outletsOf(old), 'iam.pin.reset');
    });
  }

  private async hashPin(pin: string): Promise<string> {
    if (isWeakPin(pin)) throw new ApiException('PIN_WEAK', 'PIN terlalu mudah ditebak');
    return hashArgon2id(pin);
  }

  private async scope(tx: Tx, p: BackofficePrincipal): Promise<string[]> {
    const scope = p.userId ? await permittedOutlets(tx, p.userId, PERMISSION.iamStaffManage) : [];
    return scope.length > 0 ? scope : forbid();
  }

  /**
   * Outlet sasaran ⊆ `scope` (`null` = semua outlet: hanya Owner dengan penugasan semua outlet aktif tanpa override
   * via `hasAllTenantWide`, CORE_IAM-010). Staf tanpa penugasan (`unassigned`) tak punya outlet untuk dicocokkan → idem.
   */
  private async authorize(
    tx: Tx,
    p: BackofficePrincipal,
    scope: readonly string[],
    outlets: readonly (string | null)[],
    targetRoleIds: readonly string[],
    unassigned = false,
  ): Promise<void> {
    const mine = await tx
      .selectDistinct({ roleId: userOutletRole.roleId })
      .from(userOutletRole)
      .where(eq(userOutletRole.userId, p.userId ?? ''));
    const grants = await roleGrants(tx, [...mine.map((m) => m.roleId), ...targetRoleIds]);
    const actor = mine
      .map((m) => grants(m.roleId))
      .filter((g) => g.permissions.includes(PERMISSION.iamStaffManage));
    if (actor.length === 0) forbid();
    if (unassigned || outlets.includes(null)) {
      if (
        !actor.every(isOwnerRole) ||
        !(await hasAllTenantWide(tx, p.userId ?? '', [PERMISSION.iamStaffManage]))
      )
        forbid();
    } else if (!outlets.every((o) => o !== null && scope.includes(o))) forbid();
    const targets = targetRoleIds.map(grants);
    if (!actor.every((a) => canActOn(a, targets).ok)) forbid();
  }

  /**
   * BR-01-5: diserialkan per tenant; dibaca ulang setelah kunci (statement baru melihat commit pemegang sebelumnya).
   * Hanya menghitung Owner aktif tenant-wide (`outlet_id IS NULL`) tanpa override non-Owner agar tenant tidak pernah
   * kehilangan akses `scope: 'tenant'` atau outlet lain.
   */
  private async lastOwnerGuard(tx: Tx, tenantId: string, targetId: string): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`iam.owner-guard:${tenantId}`}, 0))`,
    );
    const [other] = await tx
      .select({ id: user.id })
      .from(user)
      .innerJoin(userOutletRole, eq(userOutletRole.userId, user.id))
      .innerJoin(role, eq(role.id, userOutletRole.roleId))
      .where(
        and(
          eq(user.status, 'active'),
          ne(user.id, targetId),
          isNull(userOutletRole.outletId),
          eq(role.code, 'owner'),
          eq(role.isSystem, true),
          sql`not exists (
            select 1 from iam.user_outlet_role ov
            join iam.role ovr on ovr.tenant_id = ov.tenant_id and ovr.id = ov.role_id
            where ov.tenant_id = ${user.tenantId}
              and ov.user_id = ${user.id}
              and ov.outlet_id is not null
              and not (ovr.code = 'owner' and ovr.is_system)
          )`,
        ),
      )
      .limit(1);
    if (!other) throw new ApiException('LAST_OWNER', 'Tenant harus punya minimal satu Owner aktif');
  }

  private async revokeSessions(tx: Tx, tenantId: string, userId: string, kind?: 'pos_pin') {
    const now = this.clock.now();
    let n = 0;
    for (const f of await lockFamilies(tx, tenantId, { userId, kind }))
      n += await revokeFamily(tx, tenantId, f, now);
    return n;
  }

  private async lockTarget(tx: Tx, id: string): Promise<UserRow> {
    const [t] = await tx.select().from(user).where(eq(user.id, id)).for('no key update');
    if (!t) throw new ApiException('NOT_FOUND', 'Staf tidak ditemukan');
    return t;
  }

  private async systemRole(tx: Tx, code: SystemRoleCode): Promise<string> {
    const [r] = await tx
      .select({ id: role.id })
      .from(role)
      .where(and(eq(role.code, code), eq(role.isSystem, true)));
    if (!r) throw new Error(`Invarian: peran sistem ${code} tidak ada di tenant`);
    return r.id;
  }

  private async assertOutlets(tx: Tx, outlets: StaffOutlets): Promise<void> {
    if (outlets === 'all') return;
    const found = await tx
      .select({ id: outlet.id })
      .from(outlet)
      .where(inArray(outlet.id, [...outlets]));
    if (found.length !== outlets.length)
      throw new ApiException('OUTLET_NOT_FOUND', 'Outlet tidak ditemukan');
  }

  private async assign(
    tx: Tx,
    tenantId: string,
    userId: string,
    roleId: string,
    outlets: StaffOutlets,
  ) {
    await tx
      .insert(userOutletRole)
      .values(involved(outlets).map((outletId) => ({ tenantId, userId, roleId, outletId })));
  }

  /** Penugasan per user (semua user tenant bila `userId` kosong), penugasan semua outlet lebih dulu. */
  private async assignments(tx: Tx, userId?: string): Promise<Map<string, Assign[]>> {
    const rows = await tx
      .select({
        userId: userOutletRole.userId,
        outletId: userOutletRole.outletId,
        roleId: role.id,
        code: role.code,
        isSystem: role.isSystem,
      })
      .from(userOutletRole)
      .innerJoin(role, eq(role.id, userOutletRole.roleId))
      .where(userId === undefined ? undefined : eq(userOutletRole.userId, userId))
      .orderBy(sql`${userOutletRole.outletId} is null desc`, asc(userOutletRole.outletId));
    const out = new Map<string, Assign[]>();
    for (const { userId: u, ...a } of rows) out.set(u, [...(out.get(u) ?? []), a]);
    return out;
  }

  private pinStatus(u: UserRow, now: Date): Staff['pinStatus'] {
    return u.pinResetRequired ? 'reset_required' : pinStatusOf(u, now);
  }

  private toStaff(u: UserRow, a: readonly Assign[]): Staff {
    // Penugasan dibuat bersama staf (1–20 outlet atau semua); tanpa penugasan = invarian rusak.
    if (!a[0]) throw new Error(`Invarian: staf ${u.id} tanpa penugasan`);
    return {
      id: u.id,
      displayName: u.displayName,
      roleCode: a[0].code as SystemRoleCode,
      outlets: outletsOf(a),
      status: u.status,
      hasPin: u.pinHash !== null,
      pinStatus: this.pinStatus(u, this.clock.now()),
      hasAccount: u.accountId !== null,
    };
  }

  private async view(tx: Tx, id: string): Promise<Staff> {
    const [u] = await tx.select().from(user).where(eq(user.id, id));
    if (!u) throw new ApiException('NOT_FOUND', 'Staf tidak ditemukan');
    return this.toStaff(u, (await this.assignments(tx, id)).get(id) ?? []);
  }
}
