import {
  PERMISSION,
  StaffAdminListResponseSchema,
  StaffSchema,
  SystemRoleCodeSchema,
  UpdateStaffRequestSchema,
  CreateStaffRequestSchema,
  SetStaffPinRequestSchema,
  type ApiErrorCode,
  type BackofficeMeResponse,
  type CreateStaffRequest,
  type Staff,
  type SystemRoleCode,
  type UpdateStaffRequest,
} from '@seduhin/contracts';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { z } from 'zod';

import { ApiFailure } from '../../lib/api';
import { commonErrorText } from '../../lib/error-text';
import { boMeQuery } from '../backoffice-auth/backoffice-home';
import { boApi, boGet } from '../backoffice-auth/bo-session';

// CORE_IAM-007: kelola staf backoffice. Pembatasan di sini hanya menyaring pilihan UI; server tetap penentu (403/409).

export const staffQuery = queryOptions({
  queryKey: ['bo', 'staff'] as const,
  queryFn: () => boGet('/iam/staff', StaffAdminListResponseSchema),
});

export const ROLE_LABEL: Record<SystemRoleCode, string> = {
  owner: 'Owner',
  manager: 'Manager',
  kasir: 'Kasir',
  barista: 'Barista',
  pelayan: 'Pelayan',
};
/** Pangkat aturan sistem (story CORE_IAM-007): Owner 3, Manager 2, lainnya 1. */
const rankOf = (code: string) => (code === 'owner' ? 3 : code === 'manager' ? 2 : 1);

/** Aktor: outlet tempat ia memegang `iam.staff.manage` (P) + pangkat terendahnya di sana (server: setiap peran harus lolos). */
export interface Actor {
  id: string;
  rank: number;
  outlets: BackofficeMeResponse['outlets'];
}

export function actorOf(me: BackofficeMeResponse): Actor {
  const outlets = me.outlets.filter((o) => o.permissions.includes(PERMISSION.iamStaffManage));
  const rank = outlets.length ? Math.min(...outlets.map((o) => rankOf(o.roleCode))) : 0;
  return { id: me.user.id, rank, outlets };
}

export const isOwnerActor = (a: Actor) => a.rank === 3;

/** Peran yang boleh diberikan: pangkat < aktor; Owner boleh memberi Owner. */
export const assignableRoles = (a: Actor) =>
  SystemRoleCodeSchema.options.filter((r) => isOwnerActor(a) || rankOf(r) < a.rank);

/**
 * Bisa dikelola aktor: pangkat < aktor (Owner boleh Owner) dan seluruh outletnya ⊆ P. "Semua outlet" dan staf tanpa
 * penugasan hanya Owner.
 */
export function canManage(a: Actor, s: Staff): boolean {
  if (s.id === a.id) return true;
  if (!isOwnerActor(a) && rankOf(s.roleCode) >= a.rank) return false;
  if (s.outlets === 'all' || s.outlets.length === 0) return isOwnerActor(a);
  return s.outlets.every((id) => a.outlets.some((o) => o.id === id));
}

const STAFF_ERRORS: Partial<Record<ApiErrorCode, string>> = {
  LAST_OWNER: 'Brand harus punya minimal satu Owner aktif. Tambah atau aktifkan Owner lain dulu.',
  SELF_CHANGE_FORBIDDEN:
    'Peran, outlet, dan status akun sendiri tidak bisa diubah. Minta Owner lain mengubahnya.',
  FORBIDDEN: 'Di luar wewenang Anda: staf, peran, atau outlet ini hanya bisa diatur Owner.',
  NOT_FOUND: 'Staf tidak ditemukan. Muat ulang daftar staf.',
  NAME_TAKEN: 'Nama ini sudah dipakai staf aktif lain. Pakai nama lain.',
  PIN_WEAK: 'PIN terlalu mudah ditebak (angka sama semua atau berurutan). Pilih PIN lain.',
  OUTLET_NOT_FOUND: 'Outlet tidak ditemukan. Muat ulang halaman lalu pilih outlet lagi.',
};

/** Galat kelola staf: kode khusus dulu, lalu pesan umum. */
export function staffErrorText(e: unknown): string {
  const code = e instanceof ApiFailure ? e.error?.code : undefined;
  return (code && STAFF_ERRORS[code]) ?? commonErrorText(e);
}

export type StaffWrite =
  | { kind: 'create'; body: CreateStaffRequest }
  | { kind: 'update'; id: string; body: UpdateStaffRequest }
  | { kind: 'pin'; id: string; pin: string };

const send = (w: StaffWrite) => {
  if (w.kind === 'create')
    return boApi('/iam/staff', StaffSchema, {
      method: 'POST',
      body: CreateStaffRequestSchema.encode(w.body),
    });
  if (w.kind === 'update')
    return boApi(`/iam/staff/${w.id}`, StaffSchema, {
      method: 'PATCH',
      body: UpdateStaffRequestSchema.encode(w.body),
    });
  return boApi(`/iam/staff/${w.id}/pin`, z.null(), {
    method: 'PUT',
    body: SetStaffPinRequestSchema.encode({ pin: w.pin }),
  });
};

/**
 * Semua tulis staf: satu pengiriman per klik, lalu daftar + `/bo/me` (nama/wewenang sendiri) diambil ulang; sukses →
 * `onDone`. `gcTime: 0`: PIN di variabel mutation dibuang begitu dialog ditutup. `networkMode: 'always'`: offline = galat
 * langsung, bukan ditahan lalu terkirim diam-diam saat online.
 */
export function useStaffWrite(onDone: () => void) {
  const queryClient = useQueryClient();
  const busy = useRef(false);
  const { mutate, isPending, error } = useMutation({
    mutationFn: send,
    gcTime: 0,
    networkMode: 'always',
    onSettled: () => {
      busy.current = false;
      void queryClient.invalidateQueries({ queryKey: staffQuery.queryKey });
      void queryClient.invalidateQueries({ queryKey: boMeQuery.queryKey });
    },
  });
  const submit = (w: StaffWrite) => {
    if (busy.current) return;
    busy.current = true;
    mutate(w, { onSuccess: onDone });
  };
  return { submit, pending: isPending, error: error && staffErrorText(error) };
}
