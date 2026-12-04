import type { PinLoginResponse } from '@seduhin/contracts';
import { useSyncExternalStore } from 'react';

/** Sesi PIN hanya di memori: muat ulang halaman atau 401 → kasir memasukkan PIN lagi. */
export interface Session {
  accessToken: string;
  user: PinLoginResponse['user'];
}

let current: Session | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const session = {
  get: (): Session | null => current,
  set: (next: Session) => {
    current = next;
    emit();
  },
  clear: () => {
    if (current === null) return;
    current = null;
    emit();
  },
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export const useSession = () => useSyncExternalStore(session.subscribe, session.get);
