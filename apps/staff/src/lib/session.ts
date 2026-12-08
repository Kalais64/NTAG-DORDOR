import type { PinLoginResponse } from '@seduhin/contracts';
import { useSyncExternalStore } from 'react';

/**
 * Sesi PIN: access token di memori (muat ulang halaman → PIN lagi); refresh token di IndexedDB bersama token
 * perangkat (PLATFORM-005). `expiresAt` = jam tablet (ms) saat access token habis, untuk refresh proaktif.
 */
export interface Session {
  accessToken: string;
  expiresAt: number;
  user: PinLoginResponse['user'];
}

/** `locked`: kasir mengunci layar. `rejected`: server menjawab 401 (token habis, staf dinonaktifkan/dicabut). */
/** Jam tablet (ms) saat access token yang baru diterima habis. */
export const accessExpiry = (expiresInSeconds: number) => Date.now() + expiresInSeconds * 1000;

export type SessionEnd = 'locked' | 'rejected';

let current: Session | null = null;
let ended: SessionEnd | null = null;
/** Nomor login PIN; tetap sama saat access token diperbarui (refresh), naik di setiap `set`. */
let id = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const session = {
  get: (): Session | null => current,
  set: (next: Session) => {
    current = next;
    ended = null;
    id += 1;
    emit();
  },
  /** Login PIN yang sedang berjalan; dipakai agar refresh/401 milik sesi lama tidak menyentuh sesi baru. */
  id: () => id,
  /** Ganti access token hasil refresh, hanya bila sesi `forId` masih berjalan. */
  renew: (forId: number, accessToken: string, expiresAt: number) => {
    if (current === null || forId !== id) return false;
    current = { ...current, accessToken, expiresAt };
    emit();
    return true;
  },
  clear: (reason: SessionEnd = 'locked', forId = id) => {
    if (current === null || forId !== id) return;
    current = null;
    ended = reason;
    emit();
  },
  /** Alasan sesi terakhir berakhir (null bila sesi aktif atau belum pernah login). */
  ended: (): SessionEnd | null => ended,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export const useSession = () => useSyncExternalStore(session.subscribe, session.get);
