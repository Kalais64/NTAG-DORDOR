// @vitest-environment jsdom
import type { SseMessage } from '@seduhin/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { session, type Session } from '../../lib/session';
import type { OutletStreamOptions } from '../../lib/stream/outlet-stream';
import { CATALOG_KEY } from '../order/use-catalog';
import { SHIFT_KEY } from '../shift/use-current-shift';
import { REALTIME_DOWN_AFTER_MS, useRealtimeDown, useRealtimeSync } from './realtime-sync';

const opened = vi.hoisted(() => [] as { o: OutletStreamOptions; stop: () => void }[]);
vi.mock('../../lib/stream/outlet-stream', () => ({
  openOutletStream: (o: OutletStreamOptions) => {
    const s = { o, stop: vi.fn() };
    opened.push(s);
    return s;
  },
}));
vi.mock('../auth/use-device', () => ({ useDevice: () => ({ data: { outletId: 'outlet-1' } }) }));

const msg = (type: string): SseMessage => ({
  seq: 1,
  type,
  v: 1,
  outletId: null,
  occurredAt: '2026-12-08T03:00:00.000Z',
  ref: {},
});
const login = () => {
  session.set({ accessToken: 't', expiresAt: Date.now() + 900_000, user: {} as Session['user'] });
};

function mount() {
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
  renderHook(useRealtimeSync, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  return invalidate;
}

beforeEach(() => {
  opened.length = 0;
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  session.clear();
  vi.useRealTimers();
});

describe('useRealtimeSync [PLATFORM-008]', () => {
  it('event tipis → invalidasi query terkait saja; tipe tak dikenal diabaikan; reset → semua query', () => {
    login();
    const invalidate = mount();
    const o = opened[0]?.o;
    expect(o?.outletId).toBe('outlet-1');
    o?.onEvent(msg('ShiftOpened'));
    expect(invalidate).toHaveBeenCalledExactlyOnceWith({ queryKey: SHIFT_KEY });
    o?.onEvent(msg('TipeLain'));
    expect(invalidate).toHaveBeenCalledTimes(1);
    o?.onReset();
    expect(invalidate).toHaveBeenLastCalledWith();
  });

  it('TaxSettingsChanged dan CatalogChanged → invalidasi CATALOG_KEY (QA-SIT01-01)', () => {
    login();
    const invalidate = mount();
    const o = opened[0]?.o;
    o?.onEvent(msg('TaxSettingsChanged'));
    expect(invalidate).toHaveBeenCalledExactlyOnceWith({ queryKey: CATALOG_KEY });
    o?.onEvent(msg('CatalogChanged'));
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenLastCalledWith({ queryKey: CATALOG_KEY });
  });

  it('tanpa sesi tidak ada stream; sesi berakhir/berganti → stream lama dihentikan, sesi baru stream baru', () => {
    mount();
    expect(opened).toHaveLength(0);
    act(login);
    expect(opened).toHaveLength(1);
    act(login);
    expect(opened[0]?.stop).toHaveBeenCalled();
    expect(opened).toHaveLength(2);
    act(() => {
      session.clear();
    });
    expect(opened[1]?.stop).toHaveBeenCalled();
    expect(opened).toHaveLength(2);
  });

  it('indikator "Realtime terputus" hanya setelah > 10 dtk tidak terbuka', () => {
    login();
    mount();
    const { result } = renderHook(() => useRealtimeDown());
    const status = (open: boolean) => {
      act(() => opened[0]?.o.onStatus?.(open));
    };
    status(false);
    act(() => {
      vi.advanceTimersByTime(REALTIME_DOWN_AFTER_MS - 1);
    });
    expect(result.current).toBe(false);
    status(true);
    status(false);
    act(() => {
      vi.advanceTimersByTime(REALTIME_DOWN_AFTER_MS);
    });
    expect(result.current).toBe(true);
    status(true);
    expect(result.current).toBe(false);
  });
});
