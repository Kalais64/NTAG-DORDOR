import { CurrentShiftResponseSchema } from '@seduhin/contracts';
import { useQuery } from '@tanstack/react-query';

import { api, bearerAuth } from '../../lib/api';

export const SHIFT_KEY = ['shift', 'current'] as const;

/** Shift `open` perangkat ini (atau null) + kas awal default outlet. */
export const useCurrentShift = () =>
  useQuery({
    queryKey: SHIFT_KEY,
    queryFn: () =>
      api('/shifts/current', { auth: bearerAuth(), schema: CurrentShiftResponseSchema }),
  });
