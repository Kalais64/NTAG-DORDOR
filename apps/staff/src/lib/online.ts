import { useSyncExternalStore } from 'react';

const subscribe = (cb: () => void) => {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
};

/** Status koneksi perangkat (E1: aksi yang butuh server dinonaktifkan saat offline). */
export const useOnline = () => useSyncExternalStore(subscribe, () => navigator.onLine);
