import { randomInt } from 'node:crypto';

import { RupiahCodec, checkGroupRules } from '@seduhin/contracts';
import type { ModifierApplyError, ModifierChanges } from '@seduhin/contracts';
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { audit } from '../../../platform/audit/index.js';
import { uuidv7 } from '../../../platform/db/uuidv7.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { modifierGroup, modifierOption, product, productModifierGroup } from '../infra/schema.js';
import { bumpVersionOnce, lockCatalogWrite } from './catalog-version.js';

const TENANT = sql`platform.current_tenant_id()`;
const G_FIELDS = [
  'name',
  'minSelect',
  'maxSelect',
  'maxQtyPerOption',
  'sortOrder',
  'status',
] as const;
const O_FIELDS = ['name', 'priceDelta', 'isDefault', 'sortOrder', 'status'] as const;
const G_COLS = {
  id: modifierGroup.id,
  code: modifierGroup.code,
  name: modifierGroup.name,
  minSelect: modifierGroup.minSelect,
  maxSelect: modifierGroup.maxSelect,
  maxQtyPerOption: modifierGroup.maxQtyPerOption,
  sortOrder: modifierGroup.sortOrder,
  status: modifierGroup.status,
};
const O_COLS = {
  id: modifierOption.id,
  groupId: modifierOption.groupId,
  code: modifierOption.code,
  name: modifierOption.name,
  priceDelta: modifierOption.priceDelta,
  isDefault: modifierOption.isDefault,
  sortOrder: modifierOption.sortOrder,
  status: modifierOption.status,
};
type Group = { [K in keyof typeof G_COLS]: (typeof G_COLS)[K]['_']['data'] };
type Option = { [K in keyof typeof O_COLS]: (typeof O_COLS)[K]['_']['data'] };
interface Change<T> {
  before?: T;
  after: T;
}

const differs = <T extends object>(c: Change<T>, keys: readonly (keyof T)[]) =>
  !c.before || keys.some((k) => c.before?.[k] !== c.after[k]);
/** Isi audit: kolom bisnis, Rupiah sebagai angka JSON. */
const view = (row: object, keys: readonly string[]) =>
  Object.fromEntries(
    ['code', ...keys].map((k) => {
      const v = (row as Record<string, unknown>)[k];
      return [k, typeof v === 'bigint' ? z.encode(RupiahCodec, v) : v];
    }),
  );
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/**
 * Kode buatan server untuk baris tanpa `code` (format CORE_CATALOG-002: huruf awalan + 6 karakter base32, `G` grup unik
 * per tenant, `O` opsi unik per grup, `V` = `sku` varian unik per tenant), dibuat ulang bila bentrok dengan kode terpakai.
 */
export function serverCode(prefix: 'G' | 'O' | 'V', taken: Set<string>): string {
  let code: string;
  do code = prefix + Array.from({ length: 6 }, () => BASE32.charAt(randomInt(32))).join('');
  while (taken.has(code));
  taken.add(code);
  return code;
}
function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  return values.filter((v) => (seen.has(v) ? true : (seen.add(v), false)));
}

type Planned<T> = Change<T> & { changed: boolean };
type GroupPlan = Planned<Group> & { options: Planned<Option>[] };
/**
 * Hasil `plan`: `groups` sejajar dengan `changes.groups` (`undefined` = kode grup tak ada) dan `options` sejajar dengan
 * opsi input; `after.code` = kode akhir (termasuk buatan server) untuk memetakan galat ke sumbernya.
 */
export interface ModifierPlan {
  errors: ModifierApplyError[];
  groups: (GroupPlan | undefined)[];
  links: (Planned<string[]> & { productId: string })[];
  idOf: Map<string, string>;
  changed: boolean;
}

/**
 * `ModifierWriter.plan(tx, changes)` (CORE_CATALOG-003, BR-02-3/4/5/11): baca → validasi keadaan akhir (data lama + semua
 * perubahan) tanpa menulis; dipakai pratinjau dan `apply`. Opsi lama yang tidak disebut tetap; status grup = `active`
 * bila ada opsi aktif. Baris baru = tanpa `code` (kode dibuat server); `code` terisi = baris yang ada, selain itu
 * `NOT_FOUND` (termasuk kode milik tenant lain, yang tidak terlihat lewat RLS). Untuk `write`: panggil setelah
 * `lockCatalogWrite` dalam transaksi yang sama.
 */
async function plan(tx: Tx, changes: ModifierChanges): Promise<ModifierPlan> {
  const errors: ModifierApplyError[] = [];
  const existing = await tx.select(G_COLS).from(modifierGroup);
  const byCode = new Map<string, Group>(existing.map((g) => [g.code, g]));
  const takenGroup = new Set(byCode.keys());
  const inputCodes = changes.groups.flatMap((g) => g.code ?? []);
  for (const c of inputCodes) takenGroup.add(c);
  for (const group of duplicates(inputCodes)) errors.push({ code: 'DUPLICATE_CODE', group });
  const ids = inputCodes.flatMap((c) => byCode.get(c)?.id ?? []);
  const oldOptions: Option[] = ids.length
    ? await tx.select(O_COLS).from(modifierOption).where(inArray(modifierOption.groupId, ids))
    : [];

  const groups = changes.groups.map((g): GroupPlan | undefined => {
    const before = g.code === undefined ? undefined : byCode.get(g.code);
    if (g.code !== undefined && !before) {
      errors.push({ code: 'NOT_FOUND', group: g.code });
      return undefined;
    }
    const id = before?.id ?? uuidv7();
    const code = g.code ?? serverCode('G', takenGroup);
    const current = oldOptions.filter((o) => o.groupId === id);
    const optCodes = g.options.flatMap((o) => o.code ?? []);
    const takenOpt = new Set([...current.map((o) => o.code), ...optCodes]);
    for (const option of duplicates(optCodes))
      errors.push({ code: 'DUPLICATE_CODE', group: code, option });
    const options = g.options.map((o): Planned<Option> => {
      const prev = current.find((c) => c.code === o.code);
      if (o.code !== undefined && !prev)
        errors.push({ code: 'NOT_FOUND', group: code, option: o.code });
      const optCode = o.code ?? serverCode('O', takenOpt);
      const after = { ...o, id: prev?.id ?? uuidv7(), groupId: id, code: optCode };
      return { before: prev, after, changed: differs({ before: prev, after }, O_FIELDS) };
    });
    const final = [
      ...current.filter((c) => !optCodes.includes(c.code)),
      ...options.map((o) => o.after),
    ];
    for (const e of checkGroupRules({ ...g, options: final })) errors.push({ ...e, group: code });
    const status = final.some((o) => o.status === 'active') ? 'active' : 'archived';
    const { minSelect, maxSelect, maxQtyPerOption, sortOrder, name } = g;
    const after = {
      id,
      code,
      name,
      minSelect,
      maxSelect,
      maxQtyPerOption,
      sortOrder,
      status,
    } as const;
    return { before, after, changed: differs({ before, after }, G_FIELDS), options };
  });

  const idOf = new Map([...byCode].map(([c, g]) => [c, g.id]));
  for (const p of groups) if (p) idOf.set(p.after.code, p.after.id);
  const codeOf = new Map([...idOf].map(([c, id]) => [id, c]));
  const productIds = changes.links.map((l) => l.productId);
  for (const productId of duplicates(productIds))
    errors.push({ code: 'DUPLICATE_CODE', productId });
  const found = new Set(
    productIds.length
      ? (
          await tx.select({ id: product.id }).from(product).where(inArray(product.id, productIds))
        ).map((r) => r.id)
      : [],
  );
  const oldLinks = found.size
    ? await tx
        .select({
          productId: productModifierGroup.productId,
          groupId: productModifierGroup.groupId,
        })
        .from(productModifierGroup)
        .where(
          and(
            inArray(productModifierGroup.productId, [...found]),
            eq(productModifierGroup.status, 'active'),
          ),
        )
        .orderBy(asc(productModifierGroup.sortOrder), asc(productModifierGroup.id))
    : [];
  const links = changes.links.map(({ productId, groupCodes }) => {
    if (!found.has(productId)) errors.push({ code: 'NOT_FOUND', productId });
    for (const group of groupCodes.filter((c) => !idOf.has(c)))
      errors.push({ code: 'NOT_FOUND', group, productId });
    for (const group of duplicates(groupCodes))
      errors.push({ code: 'DUPLICATE_CODE', group, productId });
    const before = oldLinks
      .filter((l) => l.productId === productId)
      .map((l) => codeOf.get(l.groupId) ?? l.groupId);
    return {
      productId,
      before,
      after: groupCodes,
      changed: before.join('\n') !== groupCodes.join('\n'),
    };
  });
  const changed = [...groups.flatMap((g) => (g ? [g, ...g.options] : [])), ...links].some(
    (c) => c.changed,
  );
  return { errors, groups, links, idOf, changed };
}

/**
 * `ModifierWriter.write(tx, plan)`: bila ada perubahan nyata `bumpVersionOnce` → tulis → audit. Rencana yang masih
 * bergalat = galat invarian (tanpa tulisan).
 */
async function write(tx: Tx, p: ModifierPlan): Promise<void> {
  if (p.errors.length > 0) throw new Error('ModifierWriter.write: rencana masih memuat galat');
  if (!p.changed) return;
  const { idOf } = p;
  const plans = p.groups.flatMap((g) => g ?? []);
  const groupChanges = plans.filter((g) => g.changed);
  const optionChanges = plans.flatMap((g) => g.options).filter((o) => o.changed);
  const linkChanges = p.links.filter((l) => l.changed);

  await bumpVersionOnce(tx, 'modifier_change');
  const now = sql`now()`;
  for (const { before, after } of groupChanges) {
    if (before)
      await tx
        .update(modifierGroup)
        .set({ ...after, updatedAt: now })
        .where(eq(modifierGroup.id, after.id));
    else await tx.insert(modifierGroup).values({ ...after, tenantId: TENANT });
  }
  for (const { before, after } of optionChanges) {
    if (before)
      await tx
        .update(modifierOption)
        .set({ ...after, updatedAt: now })
        .where(eq(modifierOption.id, after.id));
    else await tx.insert(modifierOption).values({ ...after, tenantId: TENANT });
  }
  for (const { productId, after } of linkChanges) {
    const groupIds = after.map((c) => idOf.get(c) ?? c);
    await tx
      .update(productModifierGroup)
      .set({ status: 'archived', updatedAt: now })
      .where(
        and(
          eq(productModifierGroup.productId, productId),
          eq(productModifierGroup.status, 'active'),
          ...(groupIds.length ? [notInArray(productModifierGroup.groupId, groupIds)] : []),
        ),
      );
    if (groupIds.length)
      await tx
        .insert(productModifierGroup)
        .values(
          groupIds.map((groupId, i) => ({
            id: uuidv7(),
            tenantId: TENANT,
            productId,
            groupId,
            sortOrder: i,
          })),
        )
        .onConflictDoUpdate({
          target: [
            productModifierGroup.tenantId,
            productModifierGroup.productId,
            productModifierGroup.groupId,
          ],
          set: { status: 'active', sortOrder: sql`excluded.sort_order`, updatedAt: now },
        });
  }

  for (const { before, after } of groupChanges)
    await audit.record(tx, {
      action: 'catalog.modifier_group.update',
      entityType: 'catalog.modifier_group',
      entityId: after.id,
      ...(before && { before: view(before, G_FIELDS) }),
      after: view(after, G_FIELDS),
    });
  for (const { before, after } of optionChanges)
    await audit.record(tx, {
      action:
        before?.status === 'active' && after.status === 'archived'
          ? 'catalog.modifier_option.archive'
          : 'catalog.modifier_option.update',
      entityType: 'catalog.modifier_option',
      entityId: after.id,
      ...(before && { before: view(before, O_FIELDS) }),
      after: view(after, O_FIELDS),
    });
  for (const { productId, before, after } of linkChanges)
    await audit.record(tx, {
      action: 'catalog.product_modifier_group.update',
      entityType: 'catalog.product',
      entityId: productId,
      before: { groups: before ?? [] },
      after: { groups: after },
    });
}

/** `ModifierWriter.apply(tx, changes)`: kunci `catalog.write` → `plan` → bila valid: `write`. Galat → tanpa tulisan. */
async function apply(
  tx: Tx,
  changes: ModifierChanges,
): Promise<{ changed: boolean; errors: ModifierApplyError[] }> {
  await lockCatalogWrite(tx);
  const p = await plan(tx, changes);
  if (p.errors.length > 0) return { changed: false, errors: p.errors };
  await write(tx, p);
  return { changed: p.changed, errors: [] };
}

export const ModifierWriter = { apply, plan, write } as const;
