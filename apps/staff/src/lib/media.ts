import { useCallback, useSyncExternalStore } from 'react';

/** Cocok/tidaknya media query CSS, ikut berubah saat layar diputar. Tanpa `matchMedia` (jsdom) → false. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      if (typeof window.matchMedia !== 'function') return () => undefined;
      const mql = window.matchMedia(query);
      mql.addEventListener('change', cb);
      return () => {
        mql.removeEventListener('change', cb);
      };
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () =>
    typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false,
  );
}
