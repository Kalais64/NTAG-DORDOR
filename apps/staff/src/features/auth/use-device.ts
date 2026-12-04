import { useQuery } from '@tanstack/react-query';

import { getDevice } from '../../lib/device';

/** Perangkat terpasang (IndexedDB); null bila belum ada token. */
export const useDevice = () => useQuery({ queryKey: ['device'], queryFn: getDevice });
