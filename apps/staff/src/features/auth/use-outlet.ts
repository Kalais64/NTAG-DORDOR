import { StaffListResponseSchema, type OutletTimezone } from '@seduhin/contracts';
import { queryOptions, skipToken, useQuery } from '@tanstack/react-query';

import { api } from '../../lib/api';
import type { DeviceRow } from '../../lib/device';
import { useDevice } from './use-device';

/** `GET /pos/staff` (token perangkat): daftar staf + identitas outlet perangkat. */
export const staffQuery = (device: DeviceRow | null | undefined) =>
  queryOptions({
    queryKey: ['staff', device?.deviceId ?? null] as const,
    queryFn: device
      ? () => api('/pos/staff', { auth: { device: device.token }, schema: StaffListResponseSchema })
      : skipToken,
    staleTime: 5 * 60_000,
  });

/** Outlet perangkat ini (nama, kode, zona waktu); undefined sebelum perangkat dipasang. */
export const useOutlet = () => {
  const device = useDevice().data;
  return useQuery({ ...staffQuery(device), select: (d) => d.outlet }).data;
};

const TZ_LABEL: Record<OutletTimezone, string> = {
  'Asia/Jakarta': 'WIB',
  'Asia/Makassar': 'WITA',
  'Asia/Jayapura': 'WIT',
};
export const tzLabel = (tz: OutletTimezone) => TZ_LABEL[tz];

/** Jam `HH.mm <zona>` di zona waktu outlet (bukan zona tablet). */
export const formatOutletTime = (iso: string, tz: OutletTimezone) =>
  `${new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(new Date(iso))} ${tzLabel(tz)}`;
