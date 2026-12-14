import { CATALOG_CHANGED, SHIFT_OPENED, TAX_SETTINGS_CHANGED } from '@seduhin/contracts';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

import { session, useSession } from '../../lib/session';
import { openOutletStream } from '../../lib/stream/outlet-stream';
import { useDevice } from '../auth/use-device';
import { CATALOG_KEY } from '../order/use-catalog';
import { SHIFT_KEY } from '../shift/use-current-shift';

// Event tipis → query yang dibatalkan (data diambil ulang lewat REST, izin tetap berlaku); tipe lain diabaikan.
// KDS/riwayat order/modul outlet menambah kuncinya di sini saat query-nya ada.
export const INVALIDATE_ON: Readonly<Partial<Record<string, readonly QueryKey[]>>> = {
  [SHIFT_OPENED.type]: [SHIFT_KEY],
  [TAX_SETTINGS_CHANGED.type]: [CATALOG_KEY],
  [CATALOG_CHANGED.type]: [CATALOG_KEY],
};

/** Indikator "Realtime terputus" baru tampil setelah stream tidak terbuka selama ini (PLATFORM-008). */
export const REALTIME_DOWN_AFTER_MS = 10_000;

// State UI koneksi (bukan data server): `down` = stream yang seharusnya jalan belum/tidak terbuka > 10 dtk.
let down = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const setDown = (next: boolean) => {
  down = next;
  for (const l of listeners) l();
};
function onStatus(open: boolean) {
  if (!open) {
    timer ??= setTimeout(setDown, REALTIME_DOWN_AFTER_MS, true);
    return;
  }
  clearTimeout(timer);
  timer = undefined;
  if (down) setDown(false);
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useRealtimeDown = () => useSyncExternalStore(subscribe, () => down);

/** Satu stream per sesi PIN di perangkat ini; berhenti saat sesi berakhir/berganti. Dipakai di akar router. */
export function useRealtimeSync() {
  const queryClient = useQueryClient();
  const outletId = useDevice().data?.outletId;
  const active = useSession() !== null;
  const sid = session.id();

  useEffect(() => {
    if (!active || !outletId) return;
    const stream = openOutletStream({
      outletId,
      onStatus,
      onEvent: (m) => {
        for (const queryKey of INVALIDATE_ON[m.type] ?? [])
          void queryClient.invalidateQueries({ queryKey });
      },
      onReset: () => void queryClient.invalidateQueries(),
    });
    return () => {
      stream.stop();
      onStatus(true); // stream dihentikan sengaja: indikator dibersihkan.
    };
  }, [active, outletId, sid, queryClient]);
}
