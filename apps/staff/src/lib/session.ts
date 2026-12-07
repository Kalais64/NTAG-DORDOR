import type { PinLoginResponse } from '@seduhin/contracts';
import { useSyncExternalStore } from 'react';

/** Sesi PIN hanya di memori: muat ulang halaman atau 401 → kasir memasukkan PIN lagi. */
export interface Session {
  accessToken: string;
  user: PinLoginResponse['user'];
}

/** `locked`: kasir mengunci layar. `rejected`: server menjawab 401 (token habis, staf dinonaktifkan/dicabut). */
export type SessionEnd = 'locked' | 'rejected';

let current: Session | null = null;
let ended: SessionEnd | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const session = {
  get: (): Session | null => current,
  set: (next: Session) => {
    current = next;
    ended = null;
    emit();
  },
  clear: (reason: SessionEnd = 'locked') => {
    if (current === null) return;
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
