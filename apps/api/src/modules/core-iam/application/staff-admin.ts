import { Inject, Injectable } from '@nestjs/common';
import { PERMISSION, isWeakPin } from '@seduhin/contracts';
import type { CreateStaffRequest, Staff, StaffOutlets, SystemRoleCode } from '@seduhin/contracts';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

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
import { outletIdsOfTenant } from './outlet-ids.js';
import { permittedOutlets, roleGrants } from './permissions.js';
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
const outletsOf = (a: readonly Assign[]): StaffOutlets =>
  a.some((x) => x.outletId === null) ? 'all' : a.map((x) => x.outletId ?? '').sort();
const involved = (o: StaffOutlets | undefined): (string | null)[] =>
  o === undefined ? [] : o === 'all' ? [null] : [...o];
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
 * `P` = outlet tempat aktor memegang `iam.staff.manage`. Tulis: outlet lama DAN baru ⊆ `P` (`'all'` hanya Owner yang
 * memegang izin di semua outlet), setiap peran aktor pemegang izin `canActOn` peran lama + baru target (Owner boleh
 * Owner).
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
    return this.db.withTenant(p.ctx, async (tx) => {
      const scope = await this.scope(tx, p);
      const roleId = await this.systemRole(tx, body.roleCode);
      await this.assertOutlets(tx, body.outlets);
      await this.authorize(tx, p, scope, involved(body.outlets), [roleId]);
      const id = uuidv7();
      const { displayName } = body;
      await nameUnique(() =>
        tx.insert(user).values({ id, tenantId: p.tenantId, displayName, pinHash }),
      );
      await this.assign(tx, p.tenantId, id, roleId, body.outlets);
      await audit.record(tx, {
        action: 'iam.staff.create',
        entityType: 'iam.user',
        entityId: id,
        after: {
          displayName,
          roleCode: body.roleCode,
          outlets: body.outlets,
          pinSet: pinHash !== null,
        },
      });
      return this.view(tx, id);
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

  /** Outlet sasaran ⊆ `scope` (`null` = semua outlet: hanya Owner yang memegang izin di semua outlet tenant). */
  private async authorize(
    tx: Tx,
    p: BackofficePrincipal,
    scope: readonly string[],
    outlets: readonly (string | null)[],
    targetRoleIds: readonly string[],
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
    if (outlets.includes(null)) {
      const all = await outletIdsOfTenant(tx);
      if (!actor.every(isOwnerRole) || !all.every((o) => scope.includes(o))) forbid();
    } else if (!outlets.every((o) => o !== null && scope.includes(o))) forbid();
    const targets = targetRoleIds.map(grants);
    if (!actor.every((a) => canActOn(a, targets).ok)) forbid();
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
